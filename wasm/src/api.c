#include <emscripten.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>

#include "crapto1/crapto1.h"
#include "parity.h"
#include "hardnested_bruteforce.h"
#include "hardnested_bf_core.h"
#include "hardnested_bitarray_core.h"

#ifndef ODD_STATE
#define ODD_STATE 1
#define EVEN_STATE 0
#endif

// ============================================================
// mfkey32: Darkside attack key recovery
//
// 两次认证的 nt 不一定相同 —— 真实采集里 reader 每次生成的 challenge 都可能
// 变，所以这里跟 equipter/mfkey32v2 和 PM3 一致，接受 nt0 和 nt1 两个参数。
// 之前只收一个 nt 并在验证阶段复用它，遇到 nt 不同的样本会直接返回 -1。
//
// 参考向量（mfkey32v2 Docs/Generic.md）：
//   uid=2a234f80 nt0=240bd022 nr0=ad2e1687 ar0=57e6f7e4
//                nt1=18a4bd3e nr1=accc1a23 ar1=6f10e401
//   → a0a1a2a3a4a5
// 注意 nt0 != nt1，正是这条用例暴露了上面的问题。
// ============================================================
EMSCRIPTEN_KEEPALIVE
int64_t mfkey32(uint32_t uid, uint32_t nt0, uint32_t nr0, uint32_t ar0,
                uint32_t nt1, uint32_t nr1, uint32_t ar1) {
    struct Crypto1State *s;
    uint64_t key = -1;

    uint32_t p64 = prng_successor(nt0, 64);    // nt0 之后第 2 个 nonce
    uint32_t p64b = prng_successor(nt1, 64);   // nt1 之后第 2 个 nonce

    uint32_t ks2_0 = ar0 ^ p64;

    s = lfsr_recovery32(ks2_0, 0);
    if (!s) return -1;

    for (struct Crypto1State *p = s; (p->odd | p->even) != 0; ++p) {
        struct Crypto1State tmp = *p;
        lfsr_rollback_word(&tmp, 0, 0);
        lfsr_rollback_word(&tmp, nr0, 1);
        lfsr_rollback_word(&tmp, uid ^ nt0, 0);

        uint64_t candidate;
        crypto1_get_lfsr(&tmp, &candidate);

        // 用第二次认证交叉验证：注意 nt1 / nr1 / p64b 都来自第二组
        struct Crypto1State verify;
        crypto1_init(&verify, candidate);
        crypto1_word(&verify, uid ^ nt1, 0);
        crypto1_word(&verify, nr1, 1);
        uint32_t test_ar = crypto1_word(&verify, 0, 0) ^ p64b;

        if (test_ar == ar1) {
            key = candidate;
            break;
        }
    }

    free(s);
    return (int64_t)key;
}

// ============================================================
// nested / staticnested：已知明文 nT 及其对应的密钥流
//
// 这两个在数学上是同一个问题：
//   nested       — nT 每次不同，但采集直接给出明文 ntp 和 ks
//   staticnested — nT 固定（FM11RF08S 走 backdoor 拿到明文）
// 都退化成「ks1 = nt ^ nt_enc，反推候选 key」，区别只在多组结果怎么合并
// （求交集，交给调用方做，不在这里做）。
//
// 参考实现：Proxmark3 RRG tools/mfc/card_only/staticnested_1nt.c。
// 它的前提正是「后门或其它途径已知明文 nT」，与 MiniCopy 0x82 的返回一致。
//
// 原来的 mfkey64 已删除：它把 ks2 猜成 nt2_enc ^ uid（注释自己写着
// "approximation"），再用「不是 0 也不是全 F」当校验，返回的是垃圾。
// 宁可没有，也不要给出一个看着像密钥的东西。
// ============================================================
#define NESTED_BUF_SIZE (1 << 18)   // 2^18，与 RRG 的 KEY_SPACE_SIZE 一致
static uint64_t nested_buf[NESTED_BUF_SIZE];   // 零初始化，进 BSS，不占文件体积
static int nested_count = 0;

EMSCRIPTEN_KEEPALIVE
int nested_recover(uint32_t uid, uint32_t nt, uint32_t nt_enc) {
    nested_count = 0;

    uint32_t ks1 = nt ^ nt_enc;
    struct Crypto1State *rev = lfsr_recovery32(ks1, nt ^ uid);
    if (!rev) return 0;

    struct Crypto1State *start = rev;
    while ((rev->odd != 0 || rev->even != 0) && nested_count < NESTED_BUF_SIZE) {
        lfsr_rollback_word(rev, nt ^ uid, 0);
        uint64_t lfsr = 0;
        crypto1_get_lfsr(rev, &lfsr);
        // 只排除 0：全 0 不是合法的 48 位 LFSR 状态。
        // 千万别顺手排除 0xFFFFFFFFFFFF —— 那是最常见的默认密钥，
        // 端到端自检（scripts/selftest-crypto.mjs）就是用全 F 做的用例。
        if (lfsr != 0) {
            nested_buf[nested_count++] = lfsr;
        }
        rev++;
    }

    free(start);
    return nested_count;
}

EMSCRIPTEN_KEEPALIVE
uint32_t nested_key_hi(int idx) {
    if (idx < 0 || idx >= nested_count) return 0;
    return (uint32_t)(nested_buf[idx] >> 32);
}

EMSCRIPTEN_KEEPALIVE
uint32_t nested_key_lo(int idx) {
    if (idx < 0 || idx >= nested_count) return 0;
    return (uint32_t)(nested_buf[idx] & 0xFFFFFFFF);
}

// ============================================================
// darkside：PM3 的 nonce2key / lfsr_common_prefix
//
// 这里不能用 mfkey32 顶替，原因是数据本身不一样：
//   - darkside 的 ar 是固件**自己编出来试探的**（armsrc/iso14443a.c 里
//     mf_nr_ar[4..7] 随奇偶位一起变），并不是一张真实认证的应答；
//   - nr 的低 3 位被强制清零（nonce2key 里再 &= 0xFFFFFF1F 是对的）；
//   - 真正可用的信息是 8 组 par / ks 半字节（每轮只泄露 4 bit keystream）。
// 只有 lfsr_common_prefix 能吃这种残缺输入。mfkey32 需要完整的
// ar = ks2 ^ prng(nt,64)，喂给它只会得到垃圾或干脆没有候选 —— 这正是
// 之前「darkside 算出来的密钥认证永远不通过」的原因。
//
// 对照：
//   proxmark3/common/crapto1/crapto1.c        lfsr_common_prefix()
//   proxmark3/tools/mfc/card_only/nonce2key.c nonce2key()
//
// 自检向量就取 nonce2key.c 里那条官方示例：
//   uid=92c0456b nt=73294ab7 nr=0 ar=0
//   par=a3fbfb537343eb7b ks=070608090e060a02  → ffffffffffff
// ============================================================
#define DS_MAX_KEYS (1 << 18)
static uint64_t ds_buf[DS_MAX_KEYS];
static int ds_count = 0;

EMSCRIPTEN_KEEPALIVE
int darkside_recover(uint32_t uid, uint32_t nt, uint32_t nr, uint32_t ar,
                     const uint8_t *par_bytes, const uint8_t *ks_bytes) {
    ds_count = 0;

    // 固件只给了 28 位确定的 reader nonce（低 3 位用来一轮轮试奇偶），
    // 上游 nonce2key 同样先清掉这 3 位。
    nr &= 0xFFFFFF1F;

    // 8 字节按大端拼成 64 位，与 bytes_to_num() 一致
    uint64_t par_info = 0, ks_info = 0;
    for (int i = 0; i < 8; i++) {
        par_info = (par_info << 8) | par_bytes[i];
        ks_info = (ks_info << 8) | ks_bytes[i];
    }

    uint8_t ks3x[8];
    uint8_t par[8][8];
    for (uint32_t pos = 0; pos < 8; pos++) {
        ks3x[7 - pos] = (uint8_t)((ks_info >> (pos * 8)) & 0x0F);
        uint8_t bt = (uint8_t)((par_info >> (pos * 8)) & 0xFF);
        for (int i = 0; i < 8; i++) {
            par[7 - pos][i] = (bt >> i) & 1;
        }
    }

    // par_info == 0 时走 no_par 分支：候选会非常多，调用方必须跨轮求交集
    struct Crypto1State *states = lfsr_common_prefix(nr, ar, ks3x, par, (par_info == 0));
    if (!states) return 0;

    for (struct Crypto1State *p = states;
         (p->odd | p->even) != 0 && ds_count < DS_MAX_KEYS; p++) {
        lfsr_rollback_word(p, uid ^ nt, 0);
        crypto1_get_lfsr(p, &ds_buf[ds_count++]);
    }

    free(states);
    return ds_count;
}

EMSCRIPTEN_KEEPALIVE
uint32_t darkside_key_hi(int idx) {
    if (idx < 0 || idx >= ds_count) return 0;
    return (uint32_t)(ds_buf[idx] >> 32);
}

EMSCRIPTEN_KEEPALIVE
uint32_t darkside_key_lo(int idx) {
    if (idx < 0 || idx >= ds_count) return 0;
    return (uint32_t)(ds_buf[idx] & 0xFFFFFFFF);
}

// ============================================================
// nested 双 nonce 版本：PM3 的 lfsr_recovery32_dual
//
// 上游 mf_nested() 一次拿两组 (nt, ks) 直接 dual 恢复，交集在恢复过程中就
// 做掉了，候选从 ~2^18 掉到 ~2^12，也省掉 JS 侧两个大 Set 的求交。
// 这是 PM3 的原路径（client/src/mifare/mifarehost.c: nested_recover_keys）。
// ============================================================
EMSCRIPTEN_KEEPALIVE
int nested_recover_dual(uint32_t uid,
                        uint32_t nt1, uint32_t nt1_enc,
                        uint32_t nt2, uint32_t nt2_enc) {
    nested_count = 0;

    uint32_t ks1 = nt1 ^ nt1_enc;
    uint32_t ks2 = nt2 ^ nt2_enc;
    uint32_t in1 = nt1 ^ uid;
    uint32_t in2 = nt2 ^ uid;
    if (ks1 == ks2 || in1 == in2) return 0;   // 同一组 nonce，没有交集可算

    struct Crypto1State *rev = lfsr_recovery32_dual(ks1, in1, ks2, in2);
    if (!rev) return 0;

    struct Crypto1State *start = rev;
    while ((rev->odd != 0 || rev->even != 0) && nested_count < NESTED_BUF_SIZE) {
        lfsr_rollback_word(rev, in1, 0);
        uint64_t lfsr = 0;
        crypto1_get_lfsr(rev, &lfsr);
        if (lfsr != 0) {
            nested_buf[nested_count++] = lfsr;
        }
        rev++;
    }

    free(start);
    return nested_count;
}

// ============================================================
// FM11RF08S 2x1NT（Doegox 2024，eprint 2024/1275）
//
// 参考：
//   proxmark3/tools/mfc/card_only/staticnested_1nt.c       单条 trace → 候选字典
//   proxmark3/tools/mfc/card_only/staticnested_2x1nt_rf08s.c  两份字典按种子求交
//
// 设备 0x82 一次就给出 A、B 两条 trace（明文 nT、密文、奇偶），正好够 2x1NT。
//
// 与上游的一处**有意简化**：staticnested_1nt 会拿 nt_par_enc 的最低位再砍掉
// 一半候选。那个 4 位映射厂商没公开（bridge.py 里就得把 low/high/lowinv/highinv
// 四种都试一遍），而它只影响候选数量、不影响正确性 —— 真正的判据是两条 trace
// 的 seednt16 相等。所以这里不做奇偶过滤，直接全量候选，用种子筛。
// 代价是候选从 ~2^15 涨到 ~2^16，但筛完仍然只有几千条，认证得动。
// ============================================================
#define RF08S_MAX_KEYS (1 << 18)

static uint64_t rf08s_cand[2][RF08S_MAX_KEYS];
static int rf08s_cand_n[2];
static uint64_t rf08s_out[2][RF08S_MAX_KEYS];
static int rf08s_match_n[2];
static uint8_t rf08s_seedmap[1 << 16];

static uint16_t prev8_lfsr16[1 << 16];
static uint16_t prev14_lfsr16[1 << 16];
static int rf08s_lfsr16_ready = 0;

/** 上游 init_lfsr16_table()（staticnested_2x1nt_rf08s.c:24） */
static void rf08s_init_lfsr16(void) {
    if (rf08s_lfsr16_ready) return;
    uint16_t buffer[16] = {0};
    uint16_t x = 1;
    for (uint32_t i = 0; i < 65536 + 16; ++i) {
        prev8_lfsr16[buffer[(i + 8) % 16]] = buffer[i % 16];
        prev14_lfsr16[buffer[(i + 14) % 16]] = buffer[i % 16];
        x = x >> 1 | (x ^ x >> 2 ^ x >> 3 ^ x >> 5) << 15;
        buffer[i % 16] = (x & 0xFF) << 8 | x >> 8;
    }
    rf08s_lfsr16_ready = 1;
}

/** 上游 compute_seednt16_nt32()：key 与 nT 一起折叠成 16 位 PRNG 状态 */
static uint16_t rf08s_seed16(uint32_t nt32, uint64_t key) {
    static const uint8_t a[16] = {0, 8, 9, 4, 6, 11, 1, 15, 12, 5, 2, 13, 10, 14, 3, 7};
    static const uint8_t b[16] = {0, 13, 1, 14, 4, 10, 15, 7, 5, 3, 8, 6, 9, 2, 12, 11};

    uint16_t nt = prev14_lfsr16[nt32 >> 16];
    int odd = 1;
    for (uint8_t i = 0; i < 6 * 8; i += 8) {
        if (odd) {
            nt ^= a[(key >> i) & 0xF];
            nt ^= (b[(key >> (i + 4)) & 0xF]) << 4;
        } else {
            nt ^= b[(key >> i) & 0xF];
            nt ^= (a[(key >> (i + 4)) & 0xF]) << 4;
        }
        odd ^= 1;
        nt = prev8_lfsr16[nt];
    }
    return nt;
}

EMSCRIPTEN_KEEPALIVE
uint32_t rf08s_seed(uint32_t nt, uint64_t key) {
    rf08s_init_lfsr16();
    return rf08s_seed16(nt, key);
}

/**
 * 上游 generate_keys() 里的奇偶过滤（staticnested_1nt.c:86-101）。
 *
 * 原理：候选 key 反推出来的第二个 keystream word 的最高位，和这条 trace
 * 记录的最后一个字节的奇偶错误有关。只用到 nt_par_enc 的**最低位**，所以
 * 未知的只是「这一个 bit 到底是 0 还是 1」。
 *
 * 厂商没公开 par 这 4 位的映射（bridge.py 里得把 low/high/lowinv/highinv
 * 四种都试一遍），因此这里把 bit 当参数：调用方先试 0、不行再试 1。
 * 选错的话真 key 会被滤掉，表现为「认证全不通过」，换一个 bit 再来即可。
 */
static int rf08s_parity_ok(uint64_t lfsr, uint32_t nt, uint32_t uid, int par_bit) {
    struct Crypto1State s;
    crypto1_init(&s, lfsr);
    crypto1_word(&s, nt ^ uid, 0);
    uint32_t ks2 = crypto1_word(&s, 0, 0);

    int lastpar1 = oddparity8(nt & 0xFF);
    int kslastp = (ks2 >> 24) & 1;
    int lastpar2 = (par_bit & 1) ^ kslastp;
    return lastpar1 == lastpar2;
}

/**
 * 一条 trace 的候选密钥。slot 0 = KeyA 那条，1 = KeyB 那条。
 * par_bit 传 0/1 启用上游的奇偶过滤，传 -1 不过滤（只用于对照/调试）。
 */
EMSCRIPTEN_KEEPALIVE
int rf08s_1nt(uint32_t uid, uint32_t nt, uint32_t nt_enc, int slot, int par_bit) {
    if (slot < 0 || slot > 1) return 0;
    rf08s_cand_n[slot] = 0;

    uint32_t ks1 = nt ^ nt_enc;
    struct Crypto1State *rev = lfsr_recovery32(ks1, nt ^ uid);
    if (!rev) return 0;

    struct Crypto1State *start = rev;
    while ((rev->odd != 0 || rev->even != 0)
           && rf08s_cand_n[slot] < RF08S_MAX_KEYS) {
        lfsr_rollback_word(rev, nt ^ uid, 0);
        uint64_t k = 0;
        crypto1_get_lfsr(rev, &k);
        if (k != 0 && (par_bit < 0 || rf08s_parity_ok(k, nt, uid, par_bit))) {
            rf08s_cand[slot][rf08s_cand_n[slot]++] = k;
        }
        rev++;
    }

    free(start);
    return rf08s_cand_n[slot];
}

/**
 * 2x1NT 的核心：KeyA/KeyB 的候选里，只有 seednt16 对得上的那一对才是真的。
 *
 * 用 64 KB 的 seed 位图做筛，不做 O(n²) 交叉比较（上游那个双重循环在
 * 2^15 × 2^15 上是 1e9 次，浏览器里会卡死）。
 */
EMSCRIPTEN_KEEPALIVE
int rf08s_match(uint32_t nt_a, uint32_t nt_b) {
    rf08s_init_lfsr16();
    rf08s_match_n[0] = 0;
    rf08s_match_n[1] = 0;

    int na = rf08s_cand_n[0];
    int nb = rf08s_cand_n[1];
    if (na <= 0 || nb <= 0) return 0;

    memset(rf08s_seedmap, 0, sizeof(rf08s_seedmap));
    for (int i = 0; i < nb; i++) {
        rf08s_seedmap[rf08s_seed16(nt_b, rf08s_cand[1][i])] = 1;
    }
    for (int i = 0; i < na; i++) {
        if (rf08s_seedmap[rf08s_seed16(nt_a, rf08s_cand[0][i])]) {
            rf08s_out[0][rf08s_match_n[0]++] = rf08s_cand[0][i];
        }
    }

    memset(rf08s_seedmap, 0, sizeof(rf08s_seedmap));
    for (int i = 0; i < na; i++) {
        rf08s_seedmap[rf08s_seed16(nt_a, rf08s_cand[0][i])] = 1;
    }
    for (int i = 0; i < nb; i++) {
        if (rf08s_seedmap[rf08s_seed16(nt_b, rf08s_cand[1][i])]) {
            rf08s_out[1][rf08s_match_n[1]++] = rf08s_cand[1][i];
        }
    }

    return rf08s_match_n[0];
}

EMSCRIPTEN_KEEPALIVE
int rf08s_match_count(int slot) {
    if (slot < 0 || slot > 1) return 0;
    return rf08s_match_n[slot];
}

// 候选（未匹配）列表的访问器：UI 要显示「这条 trace 有多少候选」，
// 也方便自检脚本核对真 key 在不在里面。
EMSCRIPTEN_KEEPALIVE
int rf08s_cand_count(int slot) {
    if (slot < 0 || slot > 1) return 0;
    return rf08s_cand_n[slot];
}

EMSCRIPTEN_KEEPALIVE
uint32_t rf08s_cand_hi(int slot, int idx) {
    if (slot < 0 || slot > 1 || idx < 0 || idx >= rf08s_cand_n[slot]) return 0;
    return (uint32_t)(rf08s_cand[slot][idx] >> 32);
}

EMSCRIPTEN_KEEPALIVE
uint32_t rf08s_cand_lo(int slot, int idx) {
    if (slot < 0 || slot > 1 || idx < 0 || idx >= rf08s_cand_n[slot]) return 0;
    return (uint32_t)(rf08s_cand[slot][idx] & 0xFFFFFFFF);
}

EMSCRIPTEN_KEEPALIVE
uint32_t rf08s_match_hi(int slot, int idx) {
    if (slot < 0 || slot > 1 || idx < 0 || idx >= rf08s_match_n[slot]) return 0;
    return (uint32_t)(rf08s_out[slot][idx] >> 32);
}

EMSCRIPTEN_KEEPALIVE
uint32_t rf08s_match_lo(int slot, int idx) {
    if (slot < 0 || slot > 1 || idx < 0 || idx >= rf08s_match_n[slot]) return 0;
    return (uint32_t)(rf08s_out[slot][idx] & 0xFFFFFFFF);
}

// ============================================================
// crapto1_recover32: Low-level lfsr_recovery32 wrapper
// Returns array of candidate keys, count in out_count
// ============================================================
static uint64_t recovery_buf[4096];
static int recovery_count = 0;

EMSCRIPTEN_KEEPALIVE
int recover32(uint32_t uid, uint32_t nt, uint32_t nr, uint32_t ar) {
    recovery_count = 0;
    uint32_t p64 = prng_successor(nt, 64);
    uint32_t ks2 = ar ^ p64;

    struct Crypto1State *states = lfsr_recovery32(ks2, 0);
    if (!states) return 0;

    for (struct Crypto1State *p = states; (p->odd | p->even) != 0 && recovery_count < 4096; ++p) {
        struct Crypto1State tmp = *p;
        lfsr_rollback_word(&tmp, 0, 0);
        lfsr_rollback_word(&tmp, nr, 1);
        lfsr_rollback_word(&tmp, uid ^ nt, 0);
        crypto1_get_lfsr(&tmp, &recovery_buf[recovery_count]);
        recovery_count++;
    }

    free(states);
    return recovery_count;
}

EMSCRIPTEN_KEEPALIVE
uint32_t get_recovered_key_hi(int idx) {
    if (idx < 0 || idx >= recovery_count) return 0;
    return (uint32_t)(recovery_buf[idx] >> 32);
}

EMSCRIPTEN_KEEPALIVE
uint32_t get_recovered_key_lo(int idx) {
    if (idx < 0 || idx >= recovery_count) return 0;
    return (uint32_t)(recovery_buf[idx] & 0xFFFFFFFF);
}

// ============================================================
// Hardnested brute force
// Accepts pre-collected nonces and candidate states, runs
// bitsliced brute force with pthreads
// ============================================================

static uint64_t hn_found_key = 0;
static volatile int hn_running = 0;
static float hn_progress = 0.0f;

EMSCRIPTEN_KEEPALIVE
float hardnested_get_progress(void) {
    return hn_progress;
}

EMSCRIPTEN_KEEPALIVE
int hardnested_is_running(void) {
    return hn_running;
}

EMSCRIPTEN_KEEPALIVE
uint32_t hardnested_get_key_hi(void) {
    return (uint32_t)(hn_found_key >> 32);
}

EMSCRIPTEN_KEEPALIVE
uint32_t hardnested_get_key_lo(void) {
    return (uint32_t)(hn_found_key & 0xFFFFFFFF);
}

// Simplified hardnested: accepts nonce data and candidate state arrays
// nonce_data: array of {nonce_enc(4), par_enc(1)} packed, num_nonces entries
// odd_states, even_states: candidate state arrays (uint32_t each, terminated by -1)
// best_first_bytes: 256-byte array of sorted first bytes
EMSCRIPTEN_KEEPALIVE
int64_t hardnested_solve(
    uint32_t cuid,
    uint8_t *nonce_data, uint32_t num_nonces,
    uint32_t *odd_states, uint32_t num_odd,
    uint32_t *even_states, uint32_t num_even,
    uint8_t *best_first_bytes
) {
    hn_running = 1;
    hn_found_key = 0;
    hn_progress = 0.0f;

    // Build noncelist from packed data
    noncelist_t nonces[256];
    memset(nonces, 0, sizeof(nonces));

    for (uint32_t i = 0; i < num_nonces && i < 65536; i++) {
        uint32_t nonce_enc = *(uint32_t *)(nonce_data + i * 5);
        uint8_t par_enc = nonce_data[i * 5 + 4];
        uint8_t first_byte = (nonce_enc >> 24) & 0xff;

        noncelistentry_t *entry = calloc(1, sizeof(noncelistentry_t));
        if (!entry) continue;
        entry->nonce_enc = nonce_enc;
        entry->par_enc = par_enc;
        entry->next = nonces[first_byte].first;
        nonces[first_byte].first = entry;
        nonces[first_byte].num++;
    }

    // Build candidate statelist
    statelist_t candidates;
    candidates.states[ODD_STATE] = odd_states;
    candidates.states[EVEN_STATE] = even_states;
    candidates.len[ODD_STATE] = num_odd;
    candidates.len[EVEN_STATE] = num_even;
    candidates.next = NULL;

    // Prepare test nonces
    prepare_bf_test_nonces(nonces, best_first_bytes[0]);

    // Run brute force
    uint64_t found_key = 0;
    uint64_t maximum_states = (uint64_t)num_odd * num_even;

    bool result = brute_force_bs(NULL, &candidates, cuid, num_nonces, maximum_states, nonces, best_first_bytes, &found_key);

    // Cleanup nonce lists
    for (int i = 0; i < 256; i++) {
        noncelistentry_t *p = nonces[i].first;
        while (p) {
            noncelistentry_t *next = p->next;
            free(p);
            p = next;
        }
    }

    hn_running = 0;

    if (result) {
        hn_found_key = found_key;
        return (int64_t)found_key;
    }
    return -1;
}

// ============================================================
// Utility: PRNG successor for JS
// ============================================================
EMSCRIPTEN_KEEPALIVE
uint32_t prng_succ(uint32_t x, uint32_t n) {
    return prng_successor(x, n);
}

// ============================================================
// Utility: Validate PRNG nonce
// ============================================================
EMSCRIPTEN_KEEPALIVE
int prng_validate(uint32_t nonce) {
    return validate_prng_nonce(nonce) ? 1 : 0;
}

// ============================================================
// Utility: Nonce distance
// ============================================================
EMSCRIPTEN_KEEPALIVE
int nonce_dist(uint32_t from, uint32_t to) {
    return nonce_distance(from, to);
}

// ============================================================
// Utility: Crypto1 正向算一个 word 的密钥流
//
// 存在的唯一理由是自检：scripts/selftest-crypto.mjs 用它构造
// 「已知密钥 → keystream → nt_enc」的样本，再交给 nested_recover 反推，
// 这样 CI 每次都能验证反推逻辑，而不是只验证“能编译”。
// ============================================================
EMSCRIPTEN_KEEPALIVE
uint32_t crypto1_keystream(uint64_t key, uint32_t input) {
    struct Crypto1State s;
    crypto1_init(&s, key);
    return crypto1_word(&s, input, 0);
}

