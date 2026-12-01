import type { DarksideData, NestedData, StaticNestedData } from '@/lib/types'
import {
  filter,
  lfsrRollbackWord,
  parity32,
  prngSuccessor,
  stateToKey,
  type Crypto1State,
} from './crapto1'

function keyToHex(key: bigint): string {
  return key.toString(16).padStart(12, '0')
}

function uniqueKeys(keys: bigint[]): string[] {
  const set = new Set<string>()
  for (const k of keys) {
    set.add(keyToHex(k & 0xFFFFFFFFFFFFn))
  }
  return [...set]
}

// ---- Darkside attack (mfkey32) ----

export function solveDarkside(data: DarksideData): string[] {
  const { uid, cores } = data
  const allKeys: bigint[] = []

  for (const core of cores) {
    const { ntp, nr, ar } = core
    const nt = ntp >>> 0
    const p64 = prngSuccessor(nt, 64)

    // Compute ks2 = ar ^ p64
    const ks2 = (ar ^ p64) >>> 0

    // Try all possible odd states
    for (let odd = 0; odd < (1 << 24); odd++) {
      if (filter(odd) !== ((ks2 >>> 31) & 1)) continue

      const s: Crypto1State = { odd, even: 0 }

      // Reconstruct even bits from ks2
      let valid = true
      for (let i = 1; i < 32; i++) {
        const targetBit = (ks2 >>> (31 - i)) & 1
        // Advance the LFSR and check filter output
        const fb = parity32((s.odd & 0x29CE5C) ^ (s.even & 0x870804))
        s.even = ((s.even << 1) | (fb ^ ((nr >>> (31 - i + 1)) & 1))) >>> 0
        const tmp = s.odd
        s.odd = s.even
        s.even = tmp
        if (filter(s.odd) !== targetBit) {
          valid = false
          break
        }
      }
      if (!valid) continue

      // Roll back to get the key
      const sCopy: Crypto1State = { odd: s.odd, even: s.even }
      lfsrRollbackWord(sCopy, ar, true)
      lfsrRollbackWord(sCopy, nr, true)
      lfsrRollbackWord(sCopy, uid ^ nt, false)
      allKeys.push(stateToKey(sCopy))
    }
  }

  return uniqueKeys(allKeys)
}

// ---- Nested / static nested ----
//
// 这里原来有一套手搓实现（2^24 次 JS 循环 + 自己推的 LFSR 状态反推）。核实后
// 发现它不成立：staticnested 那条读了两组密文却只用了第一组，注释里写的
// 「XOR reveals XOR of keystreams」在代码里没有任何体现。
//
// 正确算法需要 lfsr_recovery32（Crapto1 论文里的 LFSR 反向状态恢复），JS 侧
// 没有这个基元，硬凑出来的结果必然不可信。而不可信的密钥比没有密钥更危险 ——
// 它会被填进 keyMap，最后拿去写卡。
//
// 所以这里直接抛错，走 C 引擎的 nested_recover（wasm/src/api.c，参考
// Proxmark3 RRG 的 staticnested_1nt.c）。

export function solveNested(_data: NestedData): string[] {
  throw new Error(
    'nested 需要 C 引擎的 lfsr_recovery32；JS 侧实现不可靠，已移除。' +
    '请到设置里把加密引擎切回 auto / c。',
  )
}

export function solveStaticNested(_data: StaticNestedData): string[] {
  throw new Error(
    'staticnested 需要 C 引擎的 lfsr_recovery32；JS 侧实现不可靠，已移除。' +
    '请到设置里把加密引擎切回 auto / c。',
  )
}

// ---- Hardnested attack (not implemented) ----

export function solveHardnested(_nonces: Uint8Array): string[] {
  // 尚未实现，且不能假装成功：返回空数组会被上层当成"没找到密钥"，
  // 用户会以为是卡的问题而不是代码的问题。这里直接抛，让 UI 显示真实原因。
  //
  // 要真正实现，缺的是 bitflip 表缩减这一步（不是 WASM 那层）：
  // 1. 由采集到的 nonces 统计每个字节的 Sum(a8) 置信度
  // 2. 用 bitflip 表把 2^48 状态压到 ~2^20 候选（PM3 用的是 GB 级预计算表）
  // 3. 把候选 odd/even 状态数组交给 wasmHardnestedSolve() 做笛卡尔积暴破
  // wasm/src/api.c 里的 hardnested_solve 只负责第 3 步。
  throw new Error(
    'hardnested 尚未实现：缺少 bitflip 表缩减（wasm 只提供最后一步暴破）。' +
    '请先用 staticnested / darkside，或改用桌面端 pm3。',
  )
}
