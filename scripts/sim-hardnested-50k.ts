/**
 * Hardnested simulation with 50K noise states
 * ~2.5 billion candidate combinations
 */

function parity32(x: number): number {
  x ^= x >>> 16; x ^= x >>> 8; x ^= x >>> 4; x &= 0xf
  return (0x6996 >>> x) & 1
}

function parity8(x: number): number {
  x ^= x >>> 4; x &= 0xf
  return (0x6996 >>> x) & 1
}

function filter20bit(x: number): number {
  let f = 0xf22c0 >>> ((x & 0xf) << 1) & 3
  f = (0x6c9c0 >>> ((((x >>> 4) & 0xf) | (f << 4)) << 1)) & 3
  f = (0x3c8b0 >>> ((((x >>> 8) & 0xf) | (f << 4)) << 1)) & 3
  f = (0x3e8d0 >>> ((((x >>> 12) & 0xf) | (f << 4)) << 1)) & 3
  return (0xa23e8 >>> ((((x >>> 16) & 0xf) | (f << 4)) << 1)) & 1
}

const filterlut = new Uint8Array(1 << 20)
for (let i = 0; i < (1 << 20); i++) filterlut[i] = filter20bit(i)

function filter(st: number): number {
  return filterlut[
    ((st >>> 1) & 0xf) | ((st >>> 2) & 0xf0) | ((st >>> 3) & 0xf00) |
    ((st >>> 4) & 0xf000) | ((st >>> 5) & 0xf0000)
  ]
}

interface State { odd: number; even: number }

const LF_POLY_ODD = 0x29CE5C
const LF_POLY_EVEN = 0x870804

function lfsr_feedback(odd: number, even: number): number {
  let f = (odd & LF_POLY_ODD) ^ (even & LF_POLY_EVEN)
  f ^= f >>> 16; f ^= f >>> 8; f ^= f >>> 4; f &= 0xf
  return (0x6996 >>> f) & 1
}

function createState(key: bigint): State {
  let odd = 0, even = 0
  for (let i = 47; i > 0; i -= 2) odd = (odd << 1) | Number((key >> BigInt(i)) & 1n)
  for (let i = 46; i >= 0; i -= 2) even = (even << 1) | Number((key >> BigInt(i)) & 1n)
  return { odd: odd >>> 0, even: even >>> 0 }
}

function stateToKey(s: State): bigint {
  let key = 0n
  for (let i = 23; i >= 0; i--) {
    key = (key << 1n) | BigInt((s.odd >>> i) & 1)
    key = (key << 1n) | BigInt((s.even >>> i) & 1)
  }
  return key
}

function crypto1Bit(s: State, input: number, isEnc: boolean): number {
  const ret = filter(s.odd)
  const fb = lfsr_feedback(s.odd, s.even) ^ (input & 1) ^ (isEnc ? ret : 0)
  s.even = ((s.even << 1) | fb) >>> 0
  const tmp = s.odd; s.odd = s.even; s.even = tmp
  return ret
}

function crypto1Word(s: State, input: number, isEnc: boolean): number {
  let ret = 0
  for (let i = 0; i < 32; i++) ret |= crypto1Bit(s, (input >>> i) & 1, isEnc) << i
  return ret >>> 0
}

function crypto1Byte(s: State, input: number, isEnc: boolean): number {
  let ret = 0
  for (let i = 0; i < 8; i++) ret |= crypto1Bit(s, (input >>> i) & 1, isEnc) << i
  return ret
}

// ---- Parameters ----
const TARGET_KEY = 0xa0b0c0d0e0f0n
const UID = 0xCAFEBABE
const NUM_NONCES = 512
const NOISE = 50_000

interface NonceEntry { nt: number; par_enc: number }

console.log('=== Hardnested Simulation (50K states) ===')
console.log(`Key: ${TARGET_KEY.toString(16).padStart(12, '0')}  UID: ${UID.toString(16)}`)
console.log()

// Generate nonces
const nonces: NonceEntry[] = []
for (let i = 0; i < NUM_NONCES; i++) {
  const nt = (Math.random() * 0xFFFFFFFF) >>> 0
  const s2 = createState(TARGET_KEY)
  crypto1Word(s2, UID ^ nt, false)
  let par = 0
  for (let b = 0; b < 4; b++) {
    const ntByte = (nt >>> (24 - b * 8)) & 0xff
    const ksByte = crypto1Byte(s2, 0, false)
    par |= ((parity8(ntByte) ^ parity8(ksByte)) & 1) << (3 - b)
  }
  nonces.push({ nt, par_enc: par })
}
console.log(`Generated ${NUM_NONCES} nonces`)

// Build candidates
const { odd: cOdd, even: cEven } = createState(TARGET_KEY)
const odds: number[] = [cOdd]
const evens: number[] = [cEven]
for (let i = 0; i < NOISE; i++) {
  odds.push((Math.random() * 0xFFFFFF) >>> 0)
  evens.push((Math.random() * 0xFFFFFF) >>> 0)
}
function shuffle(a: number[]) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } }
shuffle(odds)
shuffle(evens)

const total = odds.length * evens.length
console.log(`${odds.length} odd × ${evens.length} even = ${total.toLocaleString()} combos`)

// Quick test nonces for fast rejection
const test = nonces.slice(0, 6)
const verify = nonces.slice(6, 32)

function check(odd: number, even: number): bigint | null {
  const key = stateToKey({ odd, even })
  for (const { nt, par_enc } of test) {
    const sc = createState(key)
    crypto1Word(sc, UID ^ nt, false)
    let par = 0
    for (let b = 0; b < 4; b++) {
      const ntByte = (nt >>> (24 - b * 8)) & 0xff
      const ksByte = crypto1Byte(sc, 0, false)
      par |= ((parity8(ntByte) ^ parity8(ksByte)) & 1) << (3 - b)
    }
    if (par !== par_enc) return null
  }
  for (const { nt, par_enc } of verify) {
    const sc = createState(key)
    crypto1Word(sc, UID ^ nt, false)
    let par = 0
    for (let b = 0; b < 4; b++) {
      const ntByte = (nt >>> (24 - b * 8)) & 0xff
      const ksByte = crypto1Byte(sc, 0, false)
      par |= ((parity8(ntByte) ^ parity8(ksByte)) & 1) << (3 - b)
    }
    if (par !== par_enc) return null
  }
  return key
}

console.log(`Brute-forcing...`)
const t0 = performance.now()
let found: bigint | null = null
let checked = 0

outer:
for (const o of odds) {
  for (const e of evens) {
    checked++
    const k = check(o, e)
    if (k !== null) { found = k; break outer }
  }
  if (checked % 500_000 === 0) {
    const pct = (checked / total * 100).toFixed(1)
    const spd = (checked / ((performance.now() - t0) / 1000)).toFixed(0)
    process.stdout.write(`\r  ${pct}%  ${checked.toLocaleString()} checked  ${spd} pairs/s`)
  }
}

const elapsed = performance.now() - t0
process.stdout.write('\r' + ' '.repeat(80) + '\r')

console.log()
console.log(`Checked : ${checked.toLocaleString()} / ${total.toLocaleString()}`)
console.log(`Time    : ${(elapsed / 1000).toFixed(2)}s`)
console.log(`Speed   : ${(checked / (elapsed / 1000)).toFixed(0)} pairs/sec`)
console.log()
if (found !== null) {
  const hex = found.toString(16).padStart(12, '0')
  const exp = TARGET_KEY.toString(16).padStart(12, '0')
  console.log(`✓ KEY RECOVERED: ${hex}  ${hex === exp ? '(correct)' : '(MISMATCH!)'}`)
} else {
  console.log(`✗ Key not found`)
}

console.log()
console.log(`Real-world comparison:`)
console.log(`  Analysis phase reduces 2^48 → ~2^20 candidates`)
console.log(`  WASM bitsliced brute-force: ~10M-50M pairs/sec (vs ${(checked / (elapsed / 1000)).toFixed(0)} TS)`)
console.log(`  Total hardnested time: typically 5-30 seconds on modern hardware`)
