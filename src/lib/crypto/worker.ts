/**
 * 密码学 worker。
 *
 * 所有解算都走 wasm（真正的 crapto1）。solver.ts 现在只剩「说清楚为什么 JS
 * 侧不做」—— 三种攻击都依赖 lfsr_recovery32 / lfsr_common_prefix，手搓一版
 * 写错了不会报错，只会给出一把认证不过的假钥匙，那比没有更危险。
 *
 * 所以 wasm 不可用时是**报错**，不是静默回落：用 null 表示「wasm 不可用」，
 * [] 表示「算完了，没有」。
 */
import type { CryptoRequest, CryptoResponse, DarksideData } from '@/lib/types'
import { hex2bytes } from '@/lib/hex'
import { solveDarkside, solveHardnested, solveNested, solveStaticNested } from './solver'
import {
  setEngine, wasmDarksideRecover, wasmNestedRecover, wasmNestedRecoverDual, wasmRf08sSolve,
} from './wasm-loader'

/**
 * darkside 走 wasm —— PM3 的 nonce2key / lfsr_common_prefix。
 *
 * 这里以前是喂 mfkey32，方向就错了：mfkey32 要的是「两次完整认证」的
 * nr / ar，而 darkside 给的是 8 组 par + 8 个 ks 半字节，ar 还是固件自己
 * 编出来试探的（proxmark3/armsrc/iso14443a.c）。喂错了自然永远认证不通过。
 *
 * 返回 null = wasm 不可用（该回落）；返回数组 = wasm 的确定结论（可能是空）。
 * 候选是否真的属于这张卡，由调用方拿 KeyA/KeyB 各认证一次来定。
 */
async function darksideViaWasm(data: DarksideData): Promise<string[] | null> {
  const { uid, cores } = data
  if (cores.length === 0) return null

  try {
    const lists: string[][] = []
    let allParityZero = true

    for (const c of cores) {
      const par = hex2bytes(c.par.padStart(16, '0'))
      const ks = hex2bytes(c.ks1.padStart(16, '0'))
      if (par.some((b) => b !== 0)) allParityZero = false
      lists.push(await wasmDarksideRecover(uid, c.ntp, c.nr, c.ar, par, ks))
    }

    if (lists.length === 1) {
      // 单轮：候选通常个位数，少量假阳性交给卡片认证来筛
      return [...new Set(lists[0])]
    }

    // par 全 0（卡片对每次认证都回 NACK）时，no_par 分支会给上万条候选，
    // 没法逐条认证。上游也是这么处理的：跨轮求交集，不交集就别浪费时间。
    if (allParityZero) {
      let acc = new Set(lists[0])
      for (const l of lists.slice(1)) {
        const cur = new Set(l)
        acc = new Set([...acc].filter((k) => cur.has(k)))
        if (acc.size <= 1) break
      }
      return [...acc]
    }

    // par 正常时每轮各自收敛，合并去重即可（通常 1~8 条）
    return [...new Set(lists.flat())]
  } catch {
    return null
  }
}

/**
 * nested / staticnested 走 wasm。
 *
 * 单组 nonce 只能压到 2^18 量级（本地实测 38653 条）—— 这是 lfsr_recovery32
 * 的固有性质，不是实现缺陷。两组一起就能收干净：PM3 的 mf_nested() 就是这么
 * 做的（lfsr_recovery32_dual，实测直接 1 条），交集在恢复过程内完成，
 * 比「跑两遍 2^24 再拿两个大 Set 求交」快得多。
 *
 * 仍然返回数组：多组时可能还剩几个候选，调用方要么继续采，要么拿去认证。
 * null = wasm 不可用（该回落 JS）。
 */
async function nestedViaWasm(
  uid: number,
  pairs: Array<{ nt: number; ntEnc: number }>,
): Promise<string[] | null> {
  if (!pairs.length) return null

  try {
    if (pairs.length === 1) {
      return await wasmNestedRecover(uid, pairs[0].nt, pairs[0].ntEnc)
    }

    // 前两组先用 dual 收一遍
    const dual = await wasmNestedRecoverDual(
      uid, pairs[0].nt, pairs[0].ntEnc, pairs[1].nt, pairs[1].ntEnc,
    )
    if (dual.length <= 1) return dual

    // 还剩下多个候选：拿后面的组继续求交，每组都能砍掉一批
    let acc = new Set(dual)
    for (const p of pairs.slice(2)) {
      const cur = new Set(await wasmNestedRecover(uid, p.nt, p.ntEnc))
      acc = new Set([...acc].filter((k) => cur.has(k)))
      if (acc.size <= 1) break
    }
    return [...acc]
  } catch {
    return null
  }
}

self.onmessage = async (e: MessageEvent<CryptoRequest>) => {
  const start = performance.now()
  const req = e.data

  // 引擎选择在设置页里，worker 读不到 localStorage，只能随消息传进来
  if (req.engine) setEngine(req.engine)

  let keys: string[] = []
  let engine = 'js'
  let error: string | undefined
  let note: string | undefined

  try {
    switch (req.type) {
      case 'darkside': {
        const viaWasm = await darksideViaWasm(req.data)
        if (viaWasm !== null) {
          keys = viaWasm
          engine = 'wasm'
        } else {
          keys = solveDarkside(req.data)
        }
        break
      }
      case 'nested': {
        const d = req.data
        // 采集给的是 {nt1: 明文 nT, nt2: 密文}，ks 就是两者的 XOR
        const viaWasm = await nestedViaWasm(
          d.uid,
          d.cores.map((c) => ({ nt: c.nt1 >>> 0, ntEnc: c.nt2 >>> 0 })),
        )
        if (viaWasm !== null) {
          keys = viaWasm
          engine = 'wasm'
        } else {
          keys = solveNested(d)
        }
        break
      }
      case 'staticnested': {
        const d = req.data
        const viaWasm = await nestedViaWasm(
          d.uid,
          d.cores.map((c) => ({ nt: c.nt1 >>> 0, ntEnc: c.nt2 >>> 0 })),
        )
        if (viaWasm !== null) {
          keys = viaWasm
          engine = 'wasm'
        } else {
          keys = solveStaticNested(d)
        }
        break
      }
      case 'hardnested':
        keys = solveHardnested(req.data)
        break
      case 'rf08s': {
        const d = req.data
        const r = await wasmRf08sSolve(d.uid, d.ntA, d.ntEncA, d.ntB, d.ntEncB, d.parBit)
        keys = r.keys
        engine = 'wasm'
        note = `par 位=${d.parBit} · 1NT 候选 A=${r.candA} B=${r.candB} · 种子匹配 A=${r.matchedA} B=${r.matchedB}`
        break
      }
    }
  } catch (err) {
    // 不能让异常变成 unhandled rejection：那样主线程的 Promise 永远 pending，
    // 页面表现就是「点了没反应」，比报错还难查。
    error = err instanceof Error ? err.message : String(err)
    keys = []
  }

  const response: CryptoResponse = {
    type: req.type,
    keys,
    elapsed: performance.now() - start,
    engine,
    ...(note ? { note } : {}),
    ...(error ? { error } : {}),
  }

  self.postMessage(response)
}
