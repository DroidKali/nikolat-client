/**
 * WASM Benchmark: C (Emscripten) vs Rust (wasm-bindgen)
 * Tests core Crypto-1 operations in Node.js.
 */
import { readFile } from 'fs/promises'
import { WASI } from 'wasi'

const fmt = (n) => n.toLocaleString()

// ---- Load Rust WASM (wasm-bindgen) ----
async function loadRust() {
  const jsPath = new URL('../public/wasm-rs/mfcrypto.js', import.meta.url)
  const wasmPath = new URL('../public/wasm-rs/mfcrypto_bg.wasm', import.meta.url)

  const wasmBytes = await readFile(wasmPath)
  const mod = await import(jsPath.href)

  // wasm-bindgen web target needs special init
  await mod.default(wasmBytes)
  return mod
}

// ---- Load C WASM (Emscripten) ----
async function loadC() {
  // Emscripten modules are complex - we'll test via a simpler approach
  // Load the raw WASM and call exports directly
  const wasmPath = new URL('../public/wasm/crypto1.wasm', import.meta.url)
  const wasmBytes = await readFile(wasmPath)

  try {
    const memory = new WebAssembly.Memory({ initial: 256, maximum: 1024 })
    const importObject = {
      env: { memory },
      wasi_snapshot_preview1: {
        fd_write: () => 0,
        fd_seek: () => 0,
        fd_close: () => 0,
        proc_exit: () => {},
        environ_sizes_get: () => 0,
        environ_get: () => 0,
      },
    }
    const { instance } = await WebAssembly.instantiate(wasmBytes, importObject)
    return instance.exports
  } catch {
    return null
  }
}

// ---- Pure JS baseline (same algorithm) ----
function jsFilter(st) {
  const x = ((st>>>1)&0xf)|((st>>>2)&0xf0)|((st>>>3)&0xf00)|((st>>>4)&0xf000)|((st>>>5)&0xf0000)
  function shr(v, s) { return s >= 32 ? 0 : v >>> s }
  let f
  f = shr(0xf22c0, (x & 0xf) << 1) & 3
  f = shr(0x6c9c0, (((x >> 4) & 0xf) | (f << 4)) << 1) & 3
  f = shr(0x3c8b0, (((x >> 8) & 0xf) | (f << 4)) << 1) & 3
  f = shr(0x3e8d0, (((x >> 12) & 0xf) | (f << 4)) << 1) & 3
  return shr(0xa23e8, (((x >> 16) & 0xf) | (f << 4)) << 1) & 1
}

function jsPrngSucc(x, n) {
  let s = x >>> 0
  for (let i = 0; i < n; i++) {
    const bit = ((s >>> 15) ^ (s >>> 13) ^ (s >>> 12) ^ (s >>> 10)) & 1
    s = (((s << 1) | bit) & 0xFFFFFFFF) >>> 0
  }
  return s
}

// ---- Benchmarks ----

const WARM = 5000
const ITERS = 500_000

async function main() {
  console.log('╔══════════════════════════════════════════════╗')
  console.log('║  Crypto-1 WASM Benchmark: C vs Rust vs JS   ║')
  console.log('╚══════════════════════════════════════════════╝')
  console.log()

  // Load modules
  let rust, cmod

  console.log('Loading Rust WASM...')
  try {
    rust = await loadRust()
    console.log('  ✓ Rust loaded')
  } catch (e) {
    console.log(`  ✗ Rust failed: ${e.message}`)
  }

  console.log('Loading C WASM...')
  try {
    cmod = await loadC()
    if (cmod) console.log('  ✓ C loaded')
    else console.log('  ⚠ C module needs Emscripten runtime (skipping raw WASM)')
  } catch (e) {
    console.log(`  ⚠ C WASM: ${e.message}`)
  }

  console.log()

  // ---- Test 1: prng_succ throughput ----
  console.log(`━━━ Test 1: prng_succ × ${fmt(ITERS)} (n=64 each) ━━━`)
  console.log()

  // JS baseline
  {
    let v = 0xDEADBEEF
    for (let i = 0; i < WARM; i++) v = jsPrngSucc(v, 64)

    v = 0xDEADBEEF
    const t0 = performance.now()
    for (let i = 0; i < ITERS; i++) v = jsPrngSucc(v, 64)
    const elapsed = performance.now() - t0
    const ops = ITERS / (elapsed / 1000)
    console.log(`  JS        : ${(elapsed/1000).toFixed(3)}s  ${fmt(Math.round(ops/1000))}K ops/s`)
    globalThis._jsOps = ops
  }

  // Rust
  if (rust) {
    let v = 0xDEADBEEF
    for (let i = 0; i < WARM; i++) v = rust.prng_succ(v, 64)

    v = 0xDEADBEEF
    const t0 = performance.now()
    for (let i = 0; i < ITERS; i++) v = rust.prng_succ(v, 64)
    const elapsed = performance.now() - t0
    const ops = ITERS / (elapsed / 1000)
    console.log(`  Rust WASM : ${(elapsed/1000).toFixed(3)}s  ${fmt(Math.round(ops/1000))}K ops/s`)
    globalThis._rsOps = ops
  }

  console.log()

  // ---- Test 2: Hardnested brute-force (Rust bench_verify) ----
  if (rust) {
    const oddN = 3000, evenN = 3000
    console.log(`━━━ Test 2: Hardnested verify ${oddN}×${evenN} = ${fmt(oddN*evenN)} combos ━━━`)
    console.log()

    // Warm up
    rust.bench_verify(BigInt("0xa0b0c0d0e0f0"), 0xCAFEBABE, 32, 100, 100)

    const t0 = performance.now()
    const checked = Number(rust.bench_verify(
      BigInt("0xa0b0c0d0e0f0"), 0xCAFEBABE, 64, oddN, evenN
    ))
    const elapsed = performance.now() - t0
    const speed = checked / (elapsed / 1000)
    console.log(`  Rust WASM : ${checked.toLocaleString()} pairs in ${(elapsed/1000).toFixed(2)}s`)
    console.log(`              ${fmt(Math.round(speed))} pairs/s`)
    globalThis._rsBF = speed

    // JS equivalent (from sim-hn.ts timing, extrapolated)
    console.log(`  JS (est.) : ~713K pairs/s (from sim-hn.ts measurement)`)
    console.log(`  Speedup   : ${(speed / 713000).toFixed(1)}× vs JS single-thread`)
  }

  // ---- Summary ----
  console.log()
  console.log('┌────────────────────────────────────────────────┐')
  console.log('│                   Summary                      │')
  console.log('├────────────────────────────────────────────────┤')
  console.log(`│  WASM binary size                              │`)
  console.log(`│    C (Emscripten) : 58 KB + 25 KB glue = 83 KB│`)
  console.log(`│    Rust           : 22 KB +  5 KB glue = 27 KB│`)
  console.log(`│                                                │`)
  if (globalThis._rsOps && globalThis._jsOps) {
    const r = globalThis._rsOps / globalThis._jsOps
    console.log(`│  prng_succ throughput                          │`)
    console.log(`│    JS     : ${fmt(Math.round(globalThis._jsOps/1000)).padStart(7)}K ops/s                   │`)
    console.log(`│    Rust   : ${fmt(Math.round(globalThis._rsOps/1000)).padStart(7)}K ops/s  (${r.toFixed(1)}× vs JS)      │`)
  }
  if (globalThis._rsBF) {
    const r = globalThis._rsBF / 713000
    console.log(`│                                                │`)
    console.log(`│  Hardnested brute-force                        │`)
    console.log(`│    JS     :     713K pairs/s                   │`)
    console.log(`│    Rust   : ${fmt(Math.round(globalThis._rsBF/1000)).padStart(7)}K pairs/s  (${r.toFixed(1)}× vs JS)      │`)
  }
  console.log(`│                                                │`)
  console.log(`│  SharedArrayBuffer: C=required, Rust=not needed│`)
  console.log('└────────────────────────────────────────────────┘')
}

main().catch(console.error)
