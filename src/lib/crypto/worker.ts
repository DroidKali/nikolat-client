/**
 * 密码学 worker。
 *
 * 优先走 wasm（真正的 crapto1），跑不了才回落 solver.ts 里的纯 JS 实现。
 * 回落口子必须留着：wasm 文件 404、浏览器禁用 wasm、单文件版注入失败，
 * 这些情况下整个破解功能不该直接瘫掉。
 *
 * 但「能跑但没找到密钥」和「跑不了」是两件事：前者是确定性的结论，不能
 * 拿一个手搓实现去覆盖它。所以这里用 null（不可用）和 []（没找到）区分。
 */
import type { CryptoRequest, CryptoResponse, DarksideData } from '@/lib/types'
import { solveDarkside, solveHardnested, solveNested, solveStaticNested } from './solver'
import { setEngine, wasmMfkey32 } from './wasm-loader'

function toHex(key: bigint): string {
  return (key & 0xFFFFFFFFFFFFn).toString(16).padStart(12, '0')
}

/**
 * Darkside 走 wasm。
 * 返回 null = wasm 不可用（该回落）；返回数组 = wasm 的确定结论（可能是空）。
 *
 * mfkey32 要求两次认证的 nt 相同 —— 这正是 darkside 的前提（卡片 nt 固定）。
 * 如果采集到的两组 nt 不一样，说明数据本身不满足前提，交给 JS 那条路去试。
 */
async function darksideViaWasm(data: DarksideData): Promise<string[] | null> {
  const { uid, cores } = data
  if (cores.length < 2) return null

  const nt = cores[0].ntp >>> 0
  const sameNt = cores.filter((c) => (c.ntp >>> 0) === nt)
  if (sameNt.length < 2) return null

  try {
    const key = await wasmMfkey32(
      uid, nt,
      sameNt[0].nr, sameNt[0].ar,
      sameNt[1].nr, sameNt[1].ar,
    )
    // -1 是「搜完了，没有」。crapto1 的搜索是完备的，这个结论可信，
    // 不能再用一个不完整的 JS 实现去「补」出个结果来。
    return key === -1n ? [] : [toHex(key)]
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
    case 'nested':
      // TODO(crypto): 仍是 solver.ts 的手搓实现；C 侧 mfkey64 也不可用，等一起修
      keys = solveNested(req.data)
      break
    case 'staticnested':
      // TODO(crypto): 同上，staticnested 要先修实现
      keys = solveStaticNested(req.data)
      break
    case 'hardnested':
      keys = solveHardnested(req.data)
      break
  }

  const response: CryptoResponse = {
    type: req.type,
    keys,
    elapsed: performance.now() - start,
    engine,
  }

  self.postMessage(response)
}
