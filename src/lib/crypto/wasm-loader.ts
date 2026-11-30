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
  const mod = await getModule()
  const result = mod.ccall('mfkey32', 'number', ['number', 'number', 'number', 'number', 'number', 'number'],
    [uid >>> 0, nt >>> 0, nr0 >>> 0, ar0 >>> 0, nr1 >>> 0, ar1 >>> 0]) as number
  if (result === -1) return -1n
  return BigInt(result) & 0xFFFFFFFFFFFFn
}

export async function wasmRecover32(
  uid: number, nt: number, nr: number, ar: number,
): Promise<string[]> {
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
  const mod = await getModule()
  return mod.ccall('prng_succ', 'number', ['number', 'number'], [x >>> 0, n]) as number
}

export async function wasmValidatePrng(nonce: number): Promise<boolean> {
  const mod = await getModule()
  return (mod.ccall('prng_validate', 'number', ['number'], [nonce >>> 0]) as number) !== 0
}

export async function wasmNonceDistance(from: number, to: number): Promise<number> {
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
    await getModule()
    return true
  } catch {
    return false
  }
}
