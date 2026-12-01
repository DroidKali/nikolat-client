interface CryptoWasmModule {
  ccall: (name: string, returnType: string, argTypes: string[], args: unknown[]) => unknown
  cwrap: (name: string, returnType: string, argTypes: string[]) => (...args: unknown[]) => unknown
  _malloc: (size: number) => number
  _free: (ptr: number) => void
  HEAPU8: Uint8Array
  HEAPU32: Uint32Array
  getValue: (ptr: number, type: string) => number
  setValue: (ptr: number, value: number, type: string) => void
}

let modulePromise: Promise<CryptoWasmModule> | null = null

declare global {
  interface Window {
    CryptoModule?: (opts?: Record<string, unknown>) => Promise<CryptoWasmModule>
    /** 单文件版由 scripts/build-single.mjs 注入：mfcrypto.js 的源码，base64 */
    __RS_JS_B64?: string
    /** 同上：mfcrypto_bg.wasm 的字节，base64 */
    __WASM_RS_B64?: string
  }
}

// ---------------------------------------------------------------- 引擎选择
//
// C 版（Emscripten）：函数全，速度快，但依赖 pthread/SharedArrayBuffer。
// Rust 版（wasm-bindgen）：27KB、零依赖，但只导出了 mfkey32 和 prng_succ。
//
// 'auto' = C 优先，C 加载失败才回落 Rust。
export type CryptoEngine = 'auto' | 'c' | 'rust'

const ENGINE_KEY = 'nikolat.crypto-engine'

function readEngine(): CryptoEngine {
  try {
    const v = localStorage.getItem(ENGINE_KEY)
    if (v === 'c' || v === 'rust' || v === 'auto') return v
  } catch {
    // localStorage 不可用（隐私模式）时用默认值
  }
  return 'auto'
}

let engine: CryptoEngine = readEngine()

export function getEngine(): CryptoEngine {
  return engine
}

export function setEngine(e: CryptoEngine): void {
  engine = e
  try {
    localStorage.setItem(ENGINE_KEY, e)
  } catch {
    // ignore
  }
}

interface RustModule {
  default?: (input?: unknown) => Promise<unknown>
  mfkey32: (uid: number, nt: number, nr0: number, ar0: number, nr1: number, ar1: number) => bigint
  prng_succ: (x: number, n: number) => number
}

let rustPromise: Promise<RustModule> | null = null

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function loadRust(): Promise<RustModule> {
  if (!rustPromise) {
    rustPromise = (async () => {
      // 目标 URL 只能在运行时确定：单文件版是 blob:，普通版是 public/ 下的文件。
      // 不能把 '/wasm-rs/mfcrypto.js' 写成 import 的字面量 —— tsc 会把它当模块
      // 去解析，而 public/ 不在 moduleResolution 范围里，直接报 TS2307。
      const inline = window.__RS_JS_B64
      let moduleUrl = '/wasm-rs/mfcrypto.js'
      if (inline) {
        const src = new TextDecoder().decode(b64ToBytes(inline))
        moduleUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))
      }

      const mod = (await import(/* @vite-ignore */ moduleUrl)) as RustModule

      // import 已经把模块源码读进内存，blob 可以立刻回收。
      // 卸载失败时上面就抛出去了，走不到这里，泄漏一个 blob 也无所谓。
      if (inline) URL.revokeObjectURL(moduleUrl)

      if (typeof mod.default === 'function') {
        const bytes = window.__WASM_RS_B64 ? b64ToBytes(window.__WASM_RS_B64) : undefined
        if (bytes) {
          // wasm-bindgen 首选 { module_or_path }；传位置参数会走 deprecated 分支
          // 打一条 console.warn。老版本只认位置参数，所以留个兜底。
          try {
            await mod.default({ module_or_path: bytes })
          } catch {
            await mod.default(bytes)
          }
        } else {
          // 没内联时让它按 import.meta.url 自己找 mfcrypto_bg.wasm
          await mod.default()
        }
      }
      return mod
    })()
  }
  return rustPromise
}

/** C 优先、失败回落 Rust */
async function withEngine<T>(viaC: () => Promise<T>, viaRust: () => Promise<T>): Promise<T> {
  if (engine === 'c') return viaC()
  if (engine === 'rust') return viaRust()
  try {
    return await viaC()
  } catch {
    return viaRust()
  }
}

/** 只有 C 版实现的函数：明确报错，不静默算出错的结果 */
function requireC(name: string): void {
  if (engine === 'rust') {
    throw new Error(`${name} 只有 C 引擎实现（Rust 版未导出该函数），请到设置里切回 C 或 auto`)
  }
}

async function loadModule(): Promise<CryptoWasmModule> {
  const script = document.createElement('script')
  script.src = '/wasm/crypto1.js'
  await new Promise<void>((resolve, reject) => {
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Failed to load crypto1.js'))
    document.head.appendChild(script)
  })

  const factory = window.CryptoModule
  if (!factory) throw new Error('CryptoModule not found')

  return factory({
    locateFile: (path: string) => `/wasm/${path}`,
  })
}

function getModule(): Promise<CryptoWasmModule> {
  if (!modulePromise) {
    modulePromise = loadModule()
  }
  return modulePromise
}

export async function wasmMfkey32(
  uid: number, nt: number,
  nr0: number, ar0: number,
  nr1: number, ar1: number,
): Promise<bigint> {
  return withEngine(
    async () => {
      const mod = await getModule()
      const result = mod.ccall('mfkey32', 'number', ['number', 'number', 'number', 'number', 'number', 'number'],
        [uid >>> 0, nt >>> 0, nr0 >>> 0, ar0 >>> 0, nr1 >>> 0, ar1 >>> 0]) as number
      if (result === -1) return -1n
      return BigInt(result) & 0xFFFFFFFFFFFFn
    },
    async () => {
      const mod = await loadRust()
      // wasm-bindgen 把 i64 映射成 BigInt，失败约定同样是 -1
      const result = mod.mfkey32(uid >>> 0, nt >>> 0, nr0 >>> 0, ar0 >>> 0, nr1 >>> 0, ar1 >>> 0)
      if (result === -1n) return -1n
      return BigInt(result) & 0xFFFFFFFFFFFFn
    },
  )
}

export async function wasmRecover32(
  uid: number, nt: number, nr: number, ar: number,
): Promise<string[]> {
  requireC('recover32')
  const mod = await getModule()
  const count = mod.ccall('recover32', 'number', ['number', 'number', 'number', 'number'],
    [uid >>> 0, nt >>> 0, nr >>> 0, ar >>> 0]) as number

  const keys: string[] = []
  const getHi = mod.cwrap('get_recovered_key_hi', 'number', ['number']) as (i: number) => number
  const getLo = mod.cwrap('get_recovered_key_lo', 'number', ['number']) as (i: number) => number

  for (let i = 0; i < count; i++) {
    const hi = (getHi(i) >>> 0) & 0xFFFF
    const lo = getLo(i) >>> 0
    const key = (BigInt(hi) << 32n) | BigInt(lo)
    keys.push(key.toString(16).padStart(12, '0'))
  }

  return keys
}

export async function wasmPrngSuccessor(x: number, n: number): Promise<number> {
  return withEngine(
    async () => {
      const mod = await getModule()
      return mod.ccall('prng_succ', 'number', ['number', 'number'], [x >>> 0, n]) as number
    },
    async () => {
      const mod = await loadRust()
      return mod.prng_succ(x >>> 0, n) >>> 0
    },
  )
}

export async function wasmValidatePrng(nonce: number): Promise<boolean> {
  requireC('prng_validate')
  const mod = await getModule()
  return (mod.ccall('prng_validate', 'number', ['number'], [nonce >>> 0]) as number) !== 0
}

export async function wasmNonceDistance(from: number, to: number): Promise<number> {
  requireC('nonce_dist')
  const mod = await getModule()
  return mod.ccall('nonce_dist', 'number', ['number', 'number'], [from >>> 0, to >>> 0]) as number
}

export interface HardnestedInput {
  cuid: number
  nonces: Array<{ nonceEnc: number; parEnc: number }>
  oddStates: Uint32Array
  evenStates: Uint32Array
  bestFirstBytes: Uint8Array
}

export async function wasmHardnestedSolve(input: HardnestedInput): Promise<string | null> {
  requireC('hardnested_solve')
  const mod = await getModule()

  const numNonces = input.nonces.length
  const nonceDataSize = numNonces * 5
  const noncePtr = mod._malloc(nonceDataSize)

  for (let i = 0; i < numNonces; i++) {
    const offset = noncePtr + i * 5
    mod.setValue(offset, input.nonces[i].nonceEnc, 'i32')
    mod.HEAPU8[offset + 4] = input.nonces[i].parEnc
  }

  const oddPtr = mod._malloc(input.oddStates.byteLength)
  mod.HEAPU32.set(input.oddStates, oddPtr / 4)

  const evenPtr = mod._malloc(input.evenStates.byteLength)
  mod.HEAPU32.set(input.evenStates, evenPtr / 4)

  const bfbPtr = mod._malloc(256)
  mod.HEAPU8.set(input.bestFirstBytes, bfbPtr)

  const result = mod.ccall('hardnested_solve', 'number',
    ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
    [input.cuid >>> 0, noncePtr, numNonces, oddPtr, input.oddStates.length, evenPtr, input.evenStates.length, bfbPtr],
  ) as number

  mod._free(noncePtr)
  mod._free(oddPtr)
  mod._free(evenPtr)
  mod._free(bfbPtr)

  if (result === -1) return null

  const keyHi = mod.ccall('hardnested_get_key_hi', 'number', [], []) as number
  const keyLo = mod.ccall('hardnested_get_key_lo', 'number', [], []) as number
  const key = (BigInt(keyHi >>> 0) << 32n) | BigInt(keyLo >>> 0)
  return key.toString(16).padStart(12, '0')
}

export async function isWasmAvailable(): Promise<boolean> {
  try {
    if (engine === 'rust') {
      await loadRust()
    } else {
      await getModule()
    }
    return true
  } catch {
    return false
  }
}
