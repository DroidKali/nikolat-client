import type { CryptoRequest, CryptoResponse } from '@/lib/types'
import CryptoWorker from './worker?worker&inline'

export class CryptoSolver {
  private worker: Worker | null = null

  private getWorker(): Worker {
    if (!this.worker) {
      this.worker = new CryptoWorker()
    }
    return this.worker
  }

  solve(request: CryptoRequest): Promise<CryptoResponse> {
    return new Promise((resolve, reject) => {
      const worker = this.getWorker()

      const onMessage = (e: MessageEvent<CryptoResponse>) => {
        worker.removeEventListener('message', onMessage)
        worker.removeEventListener('error', onError)
        resolve(e.data)
      }

      const onError = (e: ErrorEvent) => {
        worker.removeEventListener('message', onMessage)
        worker.removeEventListener('error', onError)
        reject(new Error(e.message))
      }

      worker.addEventListener('message', onMessage)
      worker.addEventListener('error', onError)
      worker.postMessage(request)
    })
  }

  terminate(): void {
    if (this.worker) {
      this.worker.terminate()
      this.worker = null
    }
  }
}

export { isWasmAvailable, wasmRecover32, wasmMfkey32, wasmPrngSuccessor, wasmValidatePrng, wasmNonceDistance, wasmHardnestedSolve, getEngine, setEngine } from './wasm-loader'
export type { HardnestedInput, CryptoEngine } from './wasm-loader'
