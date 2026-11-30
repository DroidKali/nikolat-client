import type { CryptoRequest, CryptoResponse } from '@/lib/types'
import { solveDarkside, solveHardnested, solveNested, solveStaticNested } from './solver'

self.onmessage = (e: MessageEvent<CryptoRequest>) => {
  const start = performance.now()
  const req = e.data
  let keys: string[] = []

  switch (req.type) {
    case 'darkside':
      keys = solveDarkside(req.data)
      break
    case 'nested':
      keys = solveNested(req.data)
      break
    case 'staticnested':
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
  }

  self.postMessage(response)
}
