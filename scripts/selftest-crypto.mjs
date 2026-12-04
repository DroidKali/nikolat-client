/**
 * 密码学自检：编译出来的 wasm 是不是「算得对」，而不只是「编译通过」。
 *
 * 起因是一次真实的翻车：CI 全绿、产物齐全、bundle 也打出来了，但运行时的
 * wasm 调用路径被 tree-shake 掉了，一行都没生效。另一次是 nested_recover
 * 里顺手写了 `lfsr != 0xFFFFFFFFFFFF`，把最常见的默认密钥全 F 当成退化值
 * 过滤掉了 —— 编译毫无问题，用起来永远「找不到密钥」。
 *
 * 所以这个脚本在 build 阶段做一次闭环：
 *
 *   key + uid + nt  --crypto1_keystream-->  ks
 *   nt_enc = nt ^ ks
 *   uid, nt, nt_enc --nested_recover-->  候选集合
 *   断言 key 在候选集合里
 *
 * 正反用的是同一个模块，验证的是「反推与被反推自洽」——位序、回滚、
 * 过滤条件任何一处跑偏，候选里都不会出现原密钥。
 *
 * 用法：node scripts/selftest-crypto.mjs
 * 前置：public/wasm/crypto1.{js,wasm} 已存在（CI 里由 wasm-c job 提供）
 */
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// WASM_DIR 允许指向任意一份产物（比如从 CI 下载的 dist），方便本地复验
const wasmDir = process.env.WASM_DIR
  ? resolve(process.env.WASM_DIR)
  : join(root, 'public', 'wasm')

// emscripten 的 web 分支会摸 window / document，node 里补个最小桩
globalThis.window = globalThis
globalThis.document = {
  currentScript: { src: 'file:///selftest' },
  createElement: () => ({ style: {} }),
  head: { appendChild() {} },
  getElementById: () => null,
  addEventListener() {},
}

/** emscripten 产物是 ES module，但 node 按扩展名判断，所以先落一个 .mjs 副本 */
async function loadModule() {
  const src = join(wasmDir, 'crypto1.js')
  const tmp = join(tmpdir(), `crypto1-selftest-${process.pid}.mjs`)
  writeFileSync(tmp, readFileSync(src))
  try {
    const { default: factory } = await import(pathToFileURL(tmp).href)
    const bytes = readFileSync(join(wasmDir, 'crypto1.wasm'))
    // 这个 emscripten 版本不认 Module.wasmBinary，认 instantiateWasm 钩子
    return await factory({
      instantiateWasm(imports, successCallback) {
        WebAssembly.instantiate(bytes, imports).then(({ instance }) => successCallback(instance))
        return {}
      },
    })
  } finally {
    unlinkSync(tmp)
  }
}

const mod = await loadModule()

for (const fn of [
  '_crypto1_keystream', '_nested_recover', '_nested_recover_dual',
  '_nested_key_hi', '_nested_key_lo', '_mfkey32',
  '_darkside_recover', '_darkside_key_hi', '_darkside_key_lo',
  '_rf08s_seed', '_rf08s_1nt', '_rf08s_cand_count', '_rf08s_cand_hi', '_rf08s_cand_lo',
  '_rf08s_match', '_rf08s_match_count', '_rf08s_match_hi', '_rf08s_match_lo',
]) {
  if (typeof mod[fn] !== 'function') {
    throw new Error(`crypto1.wasm 没导出 ${fn.slice(1)}：编译参数或 KEEPALIVE 掉了`)
  }
}

// 48 位密钥用 12 位 hex；uid / nt 是 32 位，用 8 位
const hex = (k) => BigInt(k).toString(16).padStart(12, '0')
const hex32 = (v) => (v >>> 0).toString(16).padStart(8, '0')

const cases = [
  { uid: 0xa13e4902, key: 0xffffffffffffn, nt: 0x5a5a5a5a, note: '全 F · 最常见默认密钥' },
  { uid: 0x12345678, key: 0xa0a1a2a3a4a5n, nt: 0x11223344, note: 'MIFARE 默认密钥 A' },
  { uid: 0xdeadbeef, key: 0x4d3a99c351ddn, nt: 0xcafebabe, note: 'crapto1 测试向量' },
  { uid: 0x00000001, key: 0x000000000001n, nt: 0x00000000, note: '下边界' },
  { uid: 0xffffffff, key: 0xfffffffffffen, nt: 0xffffffff, note: '上边界' },
]

let failed = 0
for (const c of cases) {
  const ks = mod._crypto1_keystream(c.key, (c.uid ^ c.nt) >>> 0) >>> 0
  const ntEnc = (c.nt ^ ks) >>> 0

  const t0 = performance.now()
  const count = mod._nested_recover(c.uid >>> 0, c.nt >>> 0, ntEnc)
  const ms = performance.now() - t0

  if (count <= 0) {
    failed++
    console.log(`✗ uid=${hex32(c.uid)} nt=${hex32(c.nt)} 候选为空  [${c.note}]`)
    continue
  }

  // 候选是 2^18 量级，这是算法性质，不是缺陷；这里只要求原密钥在里面
  let hit = false
  for (let i = 0; i < count; i++) {
    const hi = mod._nested_key_hi(i) >>> 0
    const lo = mod._nested_key_lo(i) >>> 0
    if (((BigInt(hi & 0xffff) << 32n) | BigInt(lo)) === (c.key & 0xffffffffffffn)) {
      hit = true
      break
    }
  }

  if (!hit) failed++
  console.log(
    `${hit ? '✓' : '✗'} uid=${hex32(c.uid)} nt=${hex32(c.nt)} ` +
    `key=${hex(c.key)} 候选=${String(count).padStart(6)} ${ms.toFixed(0)}ms  [${c.note}]`,
  )
}

// mfkey32（darkside）：用 equipter/mfkey32v2 的官方测试向量
// 来源 Docs/Generic.md，输出明确给出 a0a1a2a3a4a5。
// 注意这组数据的 nt0 != nt1 —— 正是它暴露了「只接受同一个 nt」那个缺陷。
{
  const uid = 0x2a234f80
  const nt0 = 0x240bd022
  const nr0 = 0xad2e1687
  const ar0 = 0x57e6f7e4
  const nt1 = 0x18a4bd3e
  const nr1 = 0xaccc1a23
  const ar1 = 0x6f10e401
  const expect = 0xa0a1a2a3a4a5n

  const t0 = performance.now()
  const got = mod._mfkey32(uid, nt0, nr0, ar0, nt1, nr1, ar1)
  const ms = performance.now() - t0

  if (typeof got !== 'bigint') throw new Error('mfkey32 返回值不是 BigInt，i64 会被截断')

  const hit = got === expect
  if (!hit) failed++
  const shown = got === -1n ? '未找到' : hex(got)
  console.log(
    `${hit ? '✓' : '✗'} mfkey32 uid=${hex32(uid)} nt0=${hex32(nt0)} nt1=${hex32(nt1)} ` +
    `→ ${shown} 期望 ${hex(expect)} ${ms.toFixed(0)}ms  [mfkey32v2 官方向量]`,
  )
}

// darkside：PM3 nonce2key 的官方示例（tools/mfc/card_only/nonce2key.c 头部）
//   uid=92c0456b nt=73294ab7 par=a3fbfb537343eb7b ks=070608090e060a02
// 用法里没给 nr/ar，工具里默认 0；用同一份源码本地编译跑出来是 ffffffffffff。
// 这条同时钉住两件事：par/ks 的字节序，以及 lfsr_common_prefix 的回滚点。
{
  const uid = 0x92c0456b
  const nt = 0x73294ab7
  const parHex = 'a3fbfb537343eb7b'
  const ksHex = '070608090e060a02'
  const expect = 0xffffffffffffn

  const parPtr = mod._malloc(8)
  const ksPtr = mod._malloc(8)
  mod.HEAPU8.set(Buffer.from(parHex, 'hex'), parPtr)
  mod.HEAPU8.set(Buffer.from(ksHex, 'hex'), ksPtr)

  const t0 = performance.now()
  const count = mod._darkside_recover(uid, nt, 0, 0, parPtr, ksPtr)
  const ms = performance.now() - t0
  mod._free(parPtr)
  mod._free(ksPtr)

  let hit = false
  const got = []
  for (let i = 0; i < count; i++) {
    const hi = mod._darkside_key_hi(i) >>> 0
    const lo = mod._darkside_key_lo(i) >>> 0
    const k = (BigInt(hi & 0xffff) << 32n) | BigInt(lo)
    if (k === expect) hit = true
    if (got.length < 4) got.push(hex(k))
  }

  if (!hit) failed++
  console.log(
    `${hit ? '✓' : '✗'} darkside uid=${hex32(uid)} nt=${hex32(nt)} ` +
    `候选=${String(count).padStart(5)} [${got.join(' ')}] 期望含 ${hex(expect)} ${ms.toFixed(0)}ms  [PM3 nonce2key 示例]`,
  )
}

// nested 双 nonce：PM3 的 lfsr_recovery32_dual（mf_nested 走的就是这条）
// 用 crypto1_keystream 造两组 (nt, ks)，断言 dual 收出来就是原密钥，
// 而且候选数远小于单组（单组是 2^18 量级，dual 应该是 1）。
{
  const uid = 0x12345678
  const key = 0xa0a1a2a3a4a5n
  const nt1 = 0x11223344
  const nt2 = 0x55667788
  const ks1 = mod._crypto1_keystream(key, (uid ^ nt1) >>> 0) >>> 0
  const ks2 = mod._crypto1_keystream(key, (uid ^ nt2) >>> 0) >>> 0
  const e1 = (nt1 ^ ks1) >>> 0
  const e2 = (nt2 ^ ks2) >>> 0

  const single = mod._nested_recover(uid, nt1, e1)
  const t0 = performance.now()
  const dual = mod._nested_recover_dual(uid, nt1, e1, nt2, e2)
  const ms = performance.now() - t0

  let hit = false
  for (let i = 0; i < dual; i++) {
    const hi = mod._nested_key_hi(i) >>> 0
    const lo = mod._nested_key_lo(i) >>> 0
    if (((BigInt(hi & 0xffff) << 32n) | BigInt(lo)) === key) hit = true
  }

  const good = hit && dual <= 4
  if (!good) failed++
  console.log(
    `${good ? '✓' : '✗'} nested dual uid=${hex32(uid)} nt=${hex32(nt1)}/${hex32(nt2)} ` +
    `单组候选=${single} dual 候选=${dual} ${ms.toFixed(0)}ms  [双 nonce 收干净]`,
  )
}

// FM11RF08S 2x1NT
// ① seednt16 与 PM3 的 compute_seednt16_nt32() 逐位对齐：下面 6 组结果是用
//    proxmark3/tools/mfc/card_only/staticnested_2x1nt_rf08s.c 的源码单独编译
//    跑出来的，不是我们自己算完再抄回来的。
// ② 1NT 候选：合成一条 trace（已知 key），断言真 key 在候选里，且奇偶过滤
//    确实把数量砍下来了（这道过滤是 PM3 staticnested_1nt.c 的核心一步）。
{
  const seedCases = [
    [0x00000000, 0xffffffffffffn, 0x4b90],
    [0x7bfc7a5b, 0xa0a1a2a3a4a5n, 0xd22c],
    [0xd14191b3, 0x4d3a99c351ddn, 0x83ca],
    [0x2e9e49fc, 0x000000000001n, 0x0e8e],
    [0x11223344, 0xc0a9cf0ceb00n, 0x4aee],
    [0xffffffff, 0xfffffffffffen, 0x6802],
  ]
  let seedOk = 0
  for (const [nt, key, expect] of seedCases) {
    if (mod._rf08s_seed(nt, key) === expect) seedOk++
    else console.log(`  ✗ seed16 nt=${hex32(nt)} key=${hex(key)} 期望 ${expect.toString(16)} 实得 ${mod._rf08s_seed(nt, key).toString(16)}`)
  }
  if (seedOk !== seedCases.length) failed++
  console.log(`${seedOk === seedCases.length ? '✓' : '✗'} rf08s seednt16 ${seedOk}/${seedCases.length}  [PM3 staticnested_2x1nt 对齐]`)

  const uid = 0xa13e4902
  const key = 0xc0a9cf0ceb00n
  const nt = 0x11223344
  const ks = mod._crypto1_keystream(key, (uid ^ nt) >>> 0) >>> 0
  const ntEnc = (nt ^ ks) >>> 0

  const readCand = (slot, n) => {
    const out = []
    for (let i = 0; i < n; i++) {
      const hi = mod._rf08s_cand_hi(slot, i) >>> 0
      const lo = mod._rf08s_cand_lo(slot, i) >>> 0
      out.push((BigInt(hi & 0xffff) << 32n) | BigInt(lo))
    }
    return out
  }

  const rawN = mod._rf08s_1nt(uid, nt, ntEnc, 0, -1)
  const raw = readCand(0, rawN)

  // 合成 trace 的 par_err = 0 ⇒ 这条记录的奇偶位 = parity(ntEnc 最后字节)
  let parBit = 0
  for (let b = ntEnc & 0xff; b; b >>= 1) parBit ^= b & 1
  const fltN = mod._rf08s_1nt(uid, nt, ntEnc, 0, parBit)
  const flt = readCand(0, fltN)

  const hit = flt.includes(key)
  const shrank = fltN > 0 && fltN < rawN * 0.75
  const good = hit && shrank && raw.includes(key)
  if (!good) failed++
  console.log(
    `${good ? '✓' : '✗'} rf08s 1nt uid=${hex32(uid)} nt=${hex32(nt)} ` +
    `不过滤=${rawN} 奇偶过滤=${fltN} 真 key 在候选里=${hit}  [候选收缩]`,
  )
}

if (failed) {
  console.error(`\n${failed} 项未通过 —— 实现有问题，别发布`)
  process.exit(1)
}
console.log(`\n${cases.length}/${cases.length} nested 用例 + mfkey32 / darkside / nested-dual / rf08s 向量 全部命中`)
