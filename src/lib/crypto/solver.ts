/**
 * JS 侧「解算器」——现在只负责说清楚为什么不做。
 *
 * 三种攻击（darkside / nested / staticnested）全都依赖 crapto1 的两个基元：
 *   lfsr_recovery32 / lfsr_recovery32_dual   —— 由 keystream 反推候选密钥
 *   lfsr_common_prefix                       —— 用 par/ks 半字节反推状态
 * 这两样在 JS 里重写一遍不是不行，而是「写错了不会报错」：
 *
 *   - 曾经这里有一套手搓的 staticnested，读了两组密文却只用了第一组，注释里
 *     写的「XOR reveals XOR of keystreams」在代码里根本没有体现；
 *   - 曾经 darkside 走的是 mfkey32，把 darkside 的 (nt, nr, ar) 当成两次完整
 *     认证喂进去。darkside 的 ar 是固件自己编出来试探的应答、nr 低 3 位被清零，
 *     真实信息只有 8 组 par/ks 半字节 —— 喂错了只会得到一把认证不过的假钥匙。
 *
 * 假钥匙比没有钥匙危险：它会被填进 keyMap，最后拿去写卡。所以这里一律抛错，
 * 由 C 引擎（wasm/src/api.c，对照 proxmark3 的 crapto1 + nonce2key）负责算。
 */
import type { DarksideData, NestedData, StaticNestedData } from '@/lib/types'

const NEEDS_C = '需要 C 引擎的 crapto1（lfsr_recovery32 / lfsr_common_prefix），JS 侧实现不可靠，已移除。'
  + '请到设置里把加密引擎切回 auto 或 c。'

export function solveDarkside(_data: DarksideData): string[] {
  throw new Error(`darkside ${NEEDS_C}`)
}

export function solveNested(_data: NestedData): string[] {
  throw new Error(`nested ${NEEDS_C}`)
}

export function solveStaticNested(_data: StaticNestedData): string[] {
  throw new Error(`staticnested ${NEEDS_C}`)
}

export function solveHardnested(_nonces: Uint8Array): string[] {
  // 不能假装成功：返回空数组会被上层当成「没找到密钥」，用户会以为是卡的问题。
  // 真要做，缺的是 bitflip 表缩减这一步（不是 WASM 那层）：
  // 1. 由采集到的 nonces 统计每个字节的 Sum(a8) 置信度
  // 2. 用 bitflip 表把 2^48 状态压到 ~2^20 候选（PM3 用的是 GB 级预计算表）
  // 3. 把候选 odd/even 状态数组交给 wasmHardnestedSolve() 做笛卡尔积暴破
  throw new Error(
    'hardnested 尚未实现：缺少 bitflip 表缩减（wasm 只提供最后一步暴破）。'
    + '请先用 staticnested / darkside，或改用桌面端 pm3。',
  )
}
