/**
 * Hardnested attack simulation — realistic candidate scale.
 *
 * Real hardnested: analysis narrows 2^48 → ~2^20 states, then brute-force.
 * Here: 5001 odd × 5001 even ≈ 25M combos — representative of post-analysis scale.
 */

function parity8(x: number): number {
  x ^= x >>> 4; x &= 0xf; return (0x6996 >>> x) & 1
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
  return filterlut[((st>>>1)&0xf)|((st>>>2)&0xf0)|((st>>>3)&0xf00)|((st>>>4)&0xf000)|((st>>>5)&0xf0000)]
}
interface S { odd: number; even: number }
const LFO = 0x29CE5C, LFE = 0x870804
function fb(o: number, e: number): number {
  let f = (o & LFO) ^ (e & LFE); f ^= f>>>16; f ^= f>>>8; f ^= f>>>4; f &= 0xf; return (0x6996>>>f)&1
}
function mkState(key: bigint): S {
  let o=0,e=0
  for (let i=47;i>0;i-=2) o=(o<<1)|Number((key>>BigInt(i))&1n)
  for (let i=46;i>=0;i-=2) e=(e<<1)|Number((key>>BigInt(i))&1n)
  return {odd:o>>>0,even:e>>>0}
}
function toKey(s: S): bigint {
  let k=0n
  for (let i=23;i>=0;i--) { k=(k<<1n)|BigInt((s.odd>>>i)&1); k=(k<<1n)|BigInt((s.even>>>i)&1) }
  return k
}
function c1bit(s: S, inp: number, enc: boolean): number {
  const r = filter(s.odd)
  const f = fb(s.odd,s.even) ^ (inp&1) ^ (enc ? r : 0)
  s.even = ((s.even<<1)|f)>>>0; const t=s.odd; s.odd=s.even; s.even=t
  return r
}
function c1word(s: S, inp: number, enc: boolean): number {
  let r=0; for(let i=0;i<32;i++) r|=c1bit(s,(inp>>>i)&1,enc)<<i; return r>>>0
}
function c1byte(s: S, inp: number, enc: boolean): number {
  let r=0; for(let i=0;i<8;i++) r|=c1bit(s,(inp>>>i)&1,enc)<<i; return r
}

// ---- Config ----
const KEY = 0xa0b0c0d0e0f0n
const UID = 0xCAFEBABE
const N_NONCES = 512
const NOISE = 5_000

interface Nonce { nt: number; par: number }

console.log('╔══════════════════════════════════════╗')
console.log('║   Hardnested Attack Simulation       ║')
console.log('╚══════════════════════════════════════╝')
console.log()
console.log(`Target key  : ${KEY.toString(16).padStart(12,'0')}`)
console.log(`Card UID    : 0x${UID.toString(16)}`)
console.log()

// Step 1: Collect nonces (simulating device)
process.stdout.write('Collecting nonces... ')
const nonces: Nonce[] = []
for (let i = 0; i < N_NONCES; i++) {
  const nt = (Math.random() * 0xFFFFFFFF) >>> 0
  const s = mkState(KEY); c1word(s, UID ^ nt, false)
  let par = 0
  for (let b = 0; b < 4; b++) {
    const nb = (nt >>> (24-b*8)) & 0xff
    const kb = c1byte(s, 0, false)
    par |= ((parity8(nb) ^ parity8(kb)) & 1) << (3-b)
  }
  nonces.push({ nt, par })
}
console.log(`${N_NONCES} nonces ✓`)

// Step 2: Build candidates (analysis phase would do this)
const { odd: cO, even: cE } = mkState(KEY)
const odds = [cO], evens = [cE]
for (let i = 0; i < NOISE; i++) {
  odds.push((Math.random() * 0xFFFFFF) >>> 0)
  evens.push((Math.random() * 0xFFFFFF) >>> 0)
}
function shuf(a: number[]) { for (let i=a.length-1;i>0;i--) { const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]] } }
shuf(odds); shuf(evens)
const total = odds.length * evens.length
console.log(`Candidates  : ${odds.length} odd × ${evens.length} even = ${total.toLocaleString()}`)
console.log()

// Step 3: Brute force
const fast = nonces.slice(0, 4)   // quick reject
const deep = nonces.slice(4, 24)  // deep verify

function verify(o: number, e: number): bigint | null {
  const key = toKey({odd:o,even:e})
  for (const {nt,par} of fast) {
    const sc = mkState(key); c1word(sc, UID^nt, false)
    let p = 0
    for (let b=0;b<4;b++) { p |= ((parity8((nt>>>(24-b*8))&0xff) ^ parity8(c1byte(sc,0,false)))&1) << (3-b) }
    if (p !== par) return null
  }
  for (const {nt,par} of deep) {
    const sc = mkState(key); c1word(sc, UID^nt, false)
    let p = 0
    for (let b=0;b<4;b++) { p |= ((parity8((nt>>>(24-b*8))&0xff) ^ parity8(c1byte(sc,0,false)))&1) << (3-b) }
    if (p !== par) return null
  }
  return key
}

console.log('Brute-forcing...')
const t0 = performance.now()
let found: bigint | null = null, checked = 0

outer:
for (const o of odds) {
  for (const e of evens) {
    checked++
    const k = verify(o, e)
    if (k !== null) { found = k; break outer }
  }
  if (checked % 200_000 === 0) {
    const pct = (checked/total*100).toFixed(1)
    const spd = (checked/((performance.now()-t0)/1000)).toFixed(0)
    process.stdout.write(`\r  ${pct}% · ${checked.toLocaleString().padStart(12)} checked · ${Number(spd).toLocaleString()} pairs/s  `)
  }
}
const elapsed = performance.now() - t0
const speed = checked / (elapsed / 1000)
process.stdout.write('\r' + ' '.repeat(80) + '\r')

console.log()
console.log('┌─────────────────────────────────────┐')
console.log(`│ Checked : ${checked.toLocaleString().padStart(14)} state pairs │`)
console.log(`│ Time    : ${(elapsed/1000).toFixed(2).padStart(14)}s           │`)
console.log(`│ Speed   : ${speed.toFixed(0).padStart(10)} pairs/sec   │`)
console.log('├─────────────────────────────────────┤')
if (found !== null) {
  const hex = found.toString(16).padStart(12, '0')
  const exp = KEY.toString(16).padStart(12, '0')
  console.log(`│ ✓ KEY   : ${hex}             │`)
  console.log(`│ Match   : ${hex === exp ? 'CORRECT ✓' : 'WRONG ✗  '}                   │`)
} else {
  console.log(`│ ✗ Key not found                     │`)
}
console.log('└─────────────────────────────────────┘')
console.log()
console.log('Performance comparison:')
console.log(`  TS single-thread : ${speed.toFixed(0)} pairs/s`)
console.log(`  WASM bitsliced   : ~10-50M pairs/s (est. ${(50_000_000/speed).toFixed(0)}× faster)`)
console.log(`  Real hardnested  : 5-30s total (analysis + brute-force)`)
