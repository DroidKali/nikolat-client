/**
 * wasm 模块的加载与调用。
 *
 * 两个实现：
 *   C    — wasm/src，Emscripten 构建。函数全，是真正的 crapto1。
 *   Rust — wasm-rs，wasm-bindgen 构建。体积小，只导出 mfkey32 和 prng_succ。
 *
 * 这段代码既跑在主线程，也跑在 Web Worker（CryptoWorker）里，所以一律用
 * globalThis，不能出现 window / document —— worker 里没有这两个东西。
 */

/** Emscripten 导出的 C 函数。i64 返回值在 JS 边界是 BigInt（WASM_BIGINT 默认开）。 */
interface CryptoWasmModule {
  _malloc: (size: number) => number
  _free: (ptr: number) => void
  _mfkey32: (
    uid: number, nt0: number, nr0: number, ar0: number,
    nt1: number, nr1: number, ar1: number,
  ) => bigint
  _recover32: (uid: number, nt: number, nr: number, ar: number) => number
  _get_recovered_key_hi: (idx: number) => number
  _get_recovered_key_lo: (idx: number) => number
  _nested_recover: (uid: number, nt: number, ntEnc: number) => number
  _nested_recover_dual: (
    uid: number, nt1: number, nt1Enc: number, nt2: number, nt2Enc: number,
  ) => number
  _nested_key_hi: (idx: number) => number
  _nested_key_lo: (idx: number) => number
  _darkside_recover: (
    uid: number, nt: number, nr: number, ar: number, parPtr: number, ksPtr: number,
  ) => number
  _darkside_key_hi: (idx: number) => number
  _darkside_key_lo: (idx: number) => number
  _rf08s_seed: (nt: number, key: bigint) => number
  _rf08s_1nt: (uid: number, nt: number, ntEnc: number, slot: number, parBit: number) => number
  _rf08s_match: (ntA: number, ntB: number) => number
  _rf08s_match_count: (slot: number) => number
  _rf08s_match_hi: (slot: number, idx: number) => number
  _rf08s_match_lo: (slot: number, idx: number) => number
  _prng_succ: (x: number, n: number) => number
  _prng_validate: (nonce: number) => number
  _nonce_dist: (from: number, to: number) => number
  _hardnested_solve: (
    cuid: number, noncePtr: number, numNonces: number,
    oddPtr: number, numOdd: number, evenPtr: number, numEven: number, bfbPtr: number,
  ) => number
  _hardnested_get_key_hi: () => number
  _hardnested_get_key_lo: () => number
  HEAPU8: Uint8Array
  HEAPU32: Uint32Array
}

interface RustModule {
  default?: (input?: unknown) => Promise<unknown>
  mfkey32: (
    uid: number, nt0: number, nr0: number, ar0: number,
    nt1: number, nr1: number, ar1: number,
  ) => bigint
  prng_succ: (x: number, n: number) => number
}

/**
 * 单文件版由 scripts/build-single.mjs 注入到 globalThis 的字段。
 * 用 globalThis 而不是 window：worker 里同样要能读到。
 */
interface InjectedGlobals {
  /** crypto1.js 的源码（base64），单文件版无法按路径 fetch */
  __C_JS_B64?: string
  /** crypto1.wasm 的字节（base64） */
  __WASM_C_B64?: string
  /** mfcrypto.js 的源码（base64） */
  __RS_JS_B64?: string
  /** mfcrypto_bg.wasm 的字节（base64） */
  __WASM_RS_B64?: string
}

const injected = globalThis as unknown as InjectedGlobals

/**
 * Vite 的 base 前缀（'/' 或 '/nikolat-client/'）。
 *
 * GitHub Pages 这类子路径部署下，写成 '/wasm/crypto1.js' 会指向站点根目录，
 * 直接 404。Vite 在构建时把 import.meta.env.BASE_URL 替换成字面量，
 * worker 里也同样可用。
 */
const BASE_URL = import.meta.env.BASE_URL

let modulePromise: Promise<CryptoWasmModule> | null = null
let rustPromise: Promise<RustModule> | null = null

// ---------------------------------------------------------------- 引擎选择
//
// 'auto' = C 优先，C 加载失败才回落 Rust。
export type CryptoEngine = 'auto' | 'c' | 'rust'

const ENGINE_KEY = 'nikolat.crypto-engine'

function readEngine(): CryptoEngine {
  try {
    const v = localStorage.getItem(ENGINE_KEY)
    if (v === 'c' || v === 'rust' || v === 'auto') return v
  } catch {
    // localStorage 不存在（worker 里）或被禁用（隐私模式）时用默认值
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
    // worker 里没有 localStorage，忽略即可：worker 的引擎由主线程通过消息下发
  }
}

// ---------------------------------------------------------------- 工具

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * 动态 import 一个运行时才确定的 URL。
 *
 * 为什么不直接写 `import('/wasm/crypto1.js')`：字符串字面量的 import() 会被
 * tsc 当成模块去解析，而 public/ 不在 moduleResolution 的搜索范围里，直接报
 * TS2307。@vite-ignore 只对 Vite 有效，管不到 tsc。
 */
async function importRuntime<T>(url: string): Promise<T> {
  return (await import(/* @vite-ignore */ url)) as T
}

/** 单文件版把源码内联成 base64，这里还原成 blob URL 再 import */
function blobUrlFrom(b64: string): string {
  const src = new TextDecoder().decode(b64ToBytes(b64))
  return URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))
}

// ---------------------------------------------------------------- C 版

async function loadC(): Promise<CryptoWasmModule> {
  const inline = injected.__C_JS_B64
  const moduleUrl = inline ? blobUrlFrom(inline) : `${BASE_URL}wasm/crypto1.js`

  // EXPORT_ES6=1 构建：default 就是 MODULARIZE 的工厂函数
  const mod = await importRuntime<{
    default: (opts?: Record<string, unknown>) => Promise<CryptoWasmModule>
  }>(moduleUrl)

  // import 已经把源码读进内存，blob 可以回收（加载失败时上面就抛了，走不到这里）
  if (inline) URL.revokeObjectURL(moduleUrl)

  const opts: Record<string, unknown> = {
    locateFile: (path: string) => `${BASE_URL}wasm/${path}`,
  }
  // 单文件版没有 /wasm/ 目录，把 wasm 字节直接给它
  const wasmB64 = injected.__WASM_C_B64
  if (wasmB64) opts.wasmBinary = b64ToBytes(wasmB64)

  return mod.default(opts)
}

function getModule(): Promise<CryptoWasmModule> {
  if (!modulePromise) {
    // 失败后清空缓存，否则一次网络抖动会让 auto 永远回落到 Rust
    modulePromise = loadC().catch((e: unknown) => {
      modulePromise = null
      throw e
    })
  }
  return modulePromise
}

// ---------------------------------------------------------------- Rust 版

async function loadRust(): Promise<RustModule> {
  if (!rustPromise) {
    rustPromise = (async () => {
      const inline = injected.__RS_JS_B64
      const moduleUrl = inline ? blobUrlFrom(inline) : `${BASE_URL}wasm-rs/mfcrypto.js`

      const mod = await importRuntime<RustModule>(moduleUrl)
      if (inline) URL.revokeObjectURL(moduleUrl)

      if (typeof mod.default === 'function') {
        const bytes = injected.__WASM_RS_B64 ? b64ToBytes(injected.__WASM_RS_B64) : undefined
        if (bytes) {
          // wasm-bindgen 首选 { module_or_path }；位置参数会走 deprecated 分支打警告，
          // 但老版本只认位置参数，所以留个兜底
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
    })().catch((e: unknown) => {
      rustPromise = null
      throw e
    })
  }
  return rustPromise
}

// ---------------------------------------------------------------- 路由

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

function toKeyHex(key: bigint): string {
  return (key & 0xFFFFFFFFFFFFn).toString(16).padStart(12, '0')
}

// ---------------------------------------------------------------- 对外 API

/**
 * Darkside：两次认证 → 唯一密钥。返回 -1n 表示没找到。
 *
 * 两次的 nt 可以不同（真实采集就是这样，reader 每次生成的 challenge 会变）。
 * 第一组用来反推候选，第二组用来交叉验证。
 */
export async function wasmMfkey32(
  uid: number,
  nt0: number, nr0: number, ar0: number,
  nt1: number, nr1: number, ar1: number,
): Promise<bigint> {
  const args = [uid >>> 0, nt0 >>> 0, nr0 >>> 0, ar0 >>> 0, nt1 >>> 0, nr1 >>> 0, ar1 >>> 0] as const
  return withEngine(
    async () => {
      const mod = await getModule()
      const result = mod._mfkey32(...args)
      return result === -1n ? -1n : result & 0xFFFFFFFFFFFFn
    },
    async () => {
      const mod = await loadRust()
      // wasm-bindgen 把 i64 映射成 BigInt，失败约定同样是 -1
      const result = mod.mfkey32(...args)
      return result === -1n ? -1n : result & 0xFFFFFFFFFFFFn
    },
  )
}

/** 单组 darkside 的候选密钥（最多 4096 条，C 侧缓冲上限） */
export async function wasmRecover32(
  uid: number, nt: number, nr: number, ar: number,
): Promise<string[]> {
  requireC('recover32')
  const mod = await getModule()
  const count = mod._recover32(uid >>> 0, nt >>> 0, nr >>> 0, ar >>> 0)

  const keys: string[] = []
  for (let i = 0; i < count; i++) {
    const hi = mod._get_recovered_key_hi(i) >>> 0
    const lo = mod._get_recovered_key_lo(i) >>> 0
    // 48 位密钥：高 16 位在 hi 的低 16 位里
    keys.push(toKeyHex((BigInt(hi & 0xffff) << 32n) | BigInt(lo)))
  }
  return keys
}

/**
 * nested / staticnested 的候选密钥集合（一组 nonce 的解）。
 *
 * 输入是「明文 nT」和「同一个 nT 的密文」，C 侧用 lfsr_recovery32 反推状态再
 * 回滚成密钥。单组会给出 2^18 量级的候选 —— 这是算法的固有性质，不是 bug，
 * 必须拿多组求交集才能定位唯一密钥（见 worker 里的 intersect）。
 *
 * Rust 版没导出这个函数，engine=rust 时会明确报错。
 */
export async function wasmNestedRecover(uid: number, nt: number, ntEnc: number): Promise<string[]> {
  requireC('nested_recover')
  const mod = await getModule()
  const count = mod._nested_recover(uid >>> 0, nt >>> 0, ntEnc >>> 0)

  const keys: string[] = []
  for (let i = 0; i < count; i++) {
    const hi = mod._nested_key_hi(i) >>> 0
    const lo = mod._nested_key_lo(i) >>> 0
    keys.push(toKeyHex((BigInt(hi & 0xffff) << 32n) | BigInt(lo)))
  }
  return keys
}

/**
 * nested 双 nonce 版本 —— PM3 的 lfsr_recovery32_dual。
 *
 * 上游 mf_nested() 一次拿两组 (nt, ks) 就做交集，候选从 ~2^18 掉到个位数
 * （本地实测：单组 38653 个，dual 直接 1 个）。JS 侧两个大 Set 求交既慢又吃内存，
 * 没必要重复做一遍。
 */
export async function wasmNestedRecoverDual(
  uid: number, nt1: number, nt1Enc: number, nt2: number, nt2Enc: number,
): Promise<string[]> {
  requireC('nested_recover_dual')
  const mod = await getModule()
  const count = mod._nested_recover_dual(
    uid >>> 0, nt1 >>> 0, nt1Enc >>> 0, nt2 >>> 0, nt2Enc >>> 0,
  )

  const keys: string[] = []
  for (let i = 0; i < count; i++) {
    const hi = mod._nested_key_hi(i) >>> 0
    const lo = mod._nested_key_lo(i) >>> 0
    keys.push(toKeyHex((BigInt(hi & 0xffff) << 32n) | BigInt(lo)))
  }
  return keys
}

/**
 * darkside：PM3 的 nonce2key / lfsr_common_prefix。
 *
 * 注意这里收的是 par(8) 和 ks(8) 两段原始字节，不是「一次认证的 nr/ar」。
 * darkside 的 ar 是固件自己编出来试探的，nr 的低 3 位也被清零，只有 8 组
 * par/ks 半字节是真实信息 —— 这也正是 mfkey32 不能用在这里的原因。
 *
 * 单轮通常给几个候选；par 全 0 的「怪卡」会给上万条，调用方要跨轮求交集。
 */
export async function wasmDarksideRecover(
  uid: number, nt: number, nr: number, ar: number,
  par: Uint8Array, ks: Uint8Array,
): Promise<string[]> {
  requireC('darkside_recover')
  const mod = await getModule()

  const parPtr = mod._malloc(8)
  const ksPtr = mod._malloc(8)
  mod.HEAPU8.set(par.subarray(0, 8), parPtr)
  mod.HEAPU8.set(ks.subarray(0, 8), ksPtr)

  let count = 0
  try {
    count = mod._darkside_recover(uid >>> 0, nt >>> 0, nr >>> 0, ar >>> 0, parPtr, ksPtr)
  } finally {
    mod._free(parPtr)
    mod._free(ksPtr)
  }

  const keys: string[] = []
  for (let i = 0; i < count; i++) {
    const hi = mod._darkside_key_hi(i) >>> 0
    const lo = mod._darkside_key_lo(i) >>> 0
    keys.push(toKeyHex((BigInt(hi & 0xffff) << 32n) | BigInt(lo)))
  }
  return keys
}

export interface Rf08sResult {
  /** 两条 trace 的种子匹配结果，A/B 合并去重；拿去逐条认证 */
  keys: string[]
  /** 每条 trace 的 1NT 候选数（奇偶过滤后） */
  candA: number
  candB: number
  /** 通过 seednt16 求交后剩下的 A / B 条数 */
  matchedA: number
  matchedB: number
}

/**
 * FM11RF08S 2x1NT（Doegox 2024，eprint 2024/1275）。
 *
 * 设备 0x82 一次给出 A、B 两条 trace，正好够这个攻击：各自用 1NT 反推出
 * ~2^15 个候选，再按 seednt16 求交 —— 真 keyA/keyB 的种子相等，随机 key 的
 * 种子撞上只是概率事件。求交后仍然有上万条，必须拿去认证才定得下来。
 *
 * parBit 是那条 trace 记录的最后一个字节的奇偶假设。厂商没公开 par 的映射，
 * 所以调用方试 0、不行再试 1；选错会把真 key 滤掉（表现为认证全不过）。
 */
export async function wasmRf08sSolve(
  uid: number, ntA: number, ntEncA: number, ntB: number, ntEncB: number, parBit: number,
): Promise<Rf08sResult> {
  requireC('rf08s_1nt')
  const mod = await getModule()

  const candA = mod._rf08s_1nt(uid >>> 0, ntA >>> 0, ntEncA >>> 0, 0, parBit) | 0
  const candB = mod._rf08s_1nt(uid >>> 0, ntB >>> 0, ntEncB >>> 0, 1, parBit) | 0
  mod._rf08s_match(ntA >>> 0, ntB >>> 0)

  const matchedA = mod._rf08s_match_count(0)
  const matchedB = mod._rf08s_match_count(1)

  const seen = new Set<string>()
  for (let slot = 0; slot < 2; slot++) {
    const n = mod._rf08s_match_count(slot)
    for (let i = 0; i < n; i++) {
      const hi = mod._rf08s_match_hi(slot, i) >>> 0
      const lo = mod._rf08s_match_lo(slot, i) >>> 0
      seen.add(toKeyHex((BigInt(hi & 0xffff) << 32n) | BigInt(lo)))
    }
  }

  return { keys: [...seen], candA, candB, matchedA, matchedB }
}

export async function wasmPrngSuccessor(x: number, n: number): Promise<number> {
  return withEngine(
    async () => {
      const mod = await getModule()
      return mod._prng_succ(x >>> 0, n) >>> 0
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
  return mod._prng_validate(nonce >>> 0) !== 0
}

export async function wasmNonceDistance(from: number, to: number): Promise<number> {
  requireC('nonce_dist')
  const mod = await getModule()
  return mod._nonce_dist(from >>> 0, to >>> 0)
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
  const noncePtr = mod._malloc(numNonces * 5)
  for (let i = 0; i < numNonces; i++) {
    const offset = noncePtr + i * 5
    // 5 字节一条：uint32 密文 + uint8 奇偶位
    mod.HEAPU8[offset] = input.nonces[i].nonceEnc & 0xff
    mod.HEAPU8[offset + 1] = (input.nonces[i].nonceEnc >>> 8) & 0xff
    mod.HEAPU8[offset + 2] = (input.nonces[i].nonceEnc >>> 16) & 0xff
    mod.HEAPU8[offset + 3] = (input.nonces[i].nonceEnc >>> 24) & 0xff
    mod.HEAPU8[offset + 4] = input.nonces[i].parEnc
  }

  const oddPtr = mod._malloc(input.oddStates.byteLength)
  mod.HEAPU32.set(input.oddStates, oddPtr >>> 2)

  const evenPtr = mod._malloc(input.evenStates.byteLength)
  mod.HEAPU32.set(input.evenStates, evenPtr >>> 2)

  const bfbPtr = mod._malloc(input.bestFirstBytes.byteLength)
  mod.HEAPU8.set(input.bestFirstBytes, bfbPtr)

  const result = mod._hardnested_solve(
    input.cuid >>> 0, noncePtr, numNonces,
    oddPtr, input.oddStates.length,
    evenPtr, input.evenStates.length,
    bfbPtr,
  )

  mod._free(noncePtr)
  mod._free(oddPtr)
  mod._free(evenPtr)
  mod._free(bfbPtr)

  if (result === -1) return null

  const hi = mod._hardnested_get_key_hi() >>> 0
  const lo = mod._hardnested_get_key_lo() >>> 0
  return toKeyHex((BigInt(hi) << 32n) | BigInt(lo))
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
