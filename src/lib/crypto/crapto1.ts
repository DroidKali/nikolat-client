/**
 * Crypto-1 LFSR cipher implementation for Mifare Classic.
 * Port of crapto1 / mfkey algorithms to TypeScript.
 */

// Feedback polynomial: x^48 + x^43 + x^39 + x^38 + x^36 + x^34 + x^33 + x^31 + x^29 + x^24 + x^23 + x^21 + x^19 + x^13 + x^9 + x^7 + x^6 + x^5 + 1
// Split into two 32-bit halves for the 48-bit LFSR
// Bits 0..23 → odd register, bits 24..47 → even register

// ---- Bit manipulation helpers ----

export function parity32(x: number): number {
  x ^= x >>> 16
  x ^= x >>> 8
  x ^= x >>> 4
  x &= 0xf
  return (0x6996 >>> x) & 1
}

export function parity8(x: number): number {
  x ^= x >>> 4
  x &= 0xf
  return (0x6996 >>> x) & 1
}

// ---- Filter function (f20) ----

const LF_POLY_ODD = 0x29CE5C
const LF_POLY_EVEN = 0x870804

const filterlut: Uint8Array = (() => {
  const lut = new Uint8Array(1 << 20)
  for (let i = 0; i < (1 << 20); i++) {
    lut[i] = filter20bit(i)
  }
  return lut
})()

function filter20bit(x: number): number {
  let f: number
  f = 0xf22c0 >>> ((x & 0xf) << 1) & 3
  f = (0x6c9c0 >>> ((((x >>> 4) & 0xf) | (f << 4)) << 1)) & 3
  f = (0x3c8b0 >>> ((((x >>> 8) & 0xf) | (f << 4)) << 1)) & 3
  f = (0x3e8d0 >>> ((((x >>> 12) & 0xf) | (f << 4)) << 1)) & 3
  return (0xa23e8 >>> ((((x >>> 16) & 0xf) | (f << 4)) << 1)) & 1
}

export function filter(st: number): number {
  return filterlut[
    ((st >>> 1) & 0xf) |
    ((st >>> 2) & 0xf0) |
    ((st >>> 3) & 0xf00) |
    ((st >>> 4) & 0xf000) |
    ((st >>> 5) & 0xf0000)
  ]
}

// ---- Crypto1 state ----

export interface Crypto1State {
  odd: number
  even: number
}

export function createState(key?: bigint): Crypto1State {
  if (key === undefined) return { odd: 0, even: 0 }
  let odd = 0
  let even = 0
  for (let i = 47; i > 0; i -= 2) {
    odd = (odd << 1) | Number((key >> BigInt(i)) & 1n)
  }
  for (let i = 46; i >= 0; i -= 2) {
    even = (even << 1) | Number((key >> BigInt(i)) & 1n)
  }
  return { odd: odd >>> 0, even: even >>> 0 }
}

export function stateToKey(s: Crypto1State): bigint {
  let key = 0n
  for (let i = 23; i >= 0; i--) {
    key = (key << 1n) | BigInt((s.odd >>> i) & 1)
    key = (key << 1n) | BigInt((s.even >>> i) & 1)
  }
  return key
}

// ---- LFSR step ----

function lfsr_feedback(odd: number, even: number): number {
  let f = odd & LF_POLY_ODD
  f ^= even & LF_POLY_EVEN
  f ^= f >>> 16
  f ^= f >>> 8
  f ^= f >>> 4
  f &= 0xf
  return (0x6996 >>> f) & 1
}

export function lfsrStep(s: Crypto1State, input: number): number {
  const fb = lfsr_feedback(s.odd, s.even) ^ (input & 1)
  const out = filter(s.odd)
  s.even = ((s.even << 1) | fb) >>> 0
  // swap odd/even
  const tmp = s.odd
  s.odd = s.even
  s.even = tmp
  return out
}

// ---- Crypto1 word / byte generation ----

export function crypto1Bit(s: Crypto1State, input: number, isEncrypted: boolean): number {
  const ret = filter(s.odd)
  const fb = lfsr_feedback(s.odd, s.even) ^ (input & 1) ^ (isEncrypted ? ret : 0)
  s.even = ((s.even << 1) | fb) >>> 0
  const tmp = s.odd
  s.odd = s.even
  s.even = tmp
  return ret
}

export function crypto1Byte(s: Crypto1State, input: number, isEncrypted: boolean): number {
  let ret = 0
  for (let i = 0; i < 8; i++) {
    ret |= crypto1Bit(s, (input >>> i) & 1, isEncrypted) << i
  }
  return ret
}

export function crypto1Word(s: Crypto1State, input: number, isEncrypted: boolean): number {
  let ret = 0
  for (let i = 0; i < 32; i++) {
    ret |= crypto1Bit(s, (input >>> i) & 1, isEncrypted) << i
  }
  return ret >>> 0
}

// ---- LFSR rollback ----

export function lfsrRollbackBit(s: Crypto1State, input: number, isEncrypted: boolean): number {
  const tmp = s.odd
  s.odd = s.even
  s.even = tmp

  s.even = s.even >>> 0
  const bit = ((s.even >>> 0) & 1)
  s.even = (s.even >>> 1) >>> 0

  const fb = lfsr_feedback(s.odd, s.even)
  const out = filter(s.odd)

  s.even = (s.even | ((bit ^ fb ^ (input & 1) ^ (isEncrypted ? out : 0)) << 23)) >>> 0

  return out
}

export function lfsrRollbackByte(s: Crypto1State, input: number, isEncrypted: boolean): number {
  let ret = 0
  for (let i = 7; i >= 0; i--) {
    ret |= lfsrRollbackBit(s, (input >>> i) & 1, isEncrypted) << i
  }
  return ret
}

export function lfsrRollbackWord(s: Crypto1State, input: number, isEncrypted: boolean): number {
  let ret = 0
  for (let i = 31; i >= 0; i--) {
    ret |= lfsrRollbackBit(s, (input >>> i) & 1, isEncrypted) << i
  }
  return ret >>> 0
}

// ---- Parity / PRNG (nonce LFSR) ----

export function prngSuccessor(x: number, n: number): number {
  let s = x >>> 0
  for (let i = 0; i < n; i++) {
    const bit = (((s >>> 15) ^ (s >>> 13) ^ (s >>> 12) ^ (s >>> 10)) & 1)
    s = (((s << 1) | bit) & 0xFFFFFFFF) >>> 0
  }
  return s
}

export function nonceParity(nt: number): number {
  return (
    (parity8((nt >>> 24) & 0xff) << 3) |
    (parity8((nt >>> 16) & 0xff) << 2) |
    (parity8((nt >>> 8) & 0xff) << 1) |
    parity8(nt & 0xff)
  )
}

// ---- Recovery: lfsr_recovery32 (Darkside / mfkey32) ----

export function lfsrRecovery32(ks2: number, input: number): Crypto1State[] {
  const states: Crypto1State[] = []
  const ks3 = ks2 >>> 0

  for (let odd = 0; odd < (1 << 24); odd++) {
    if (filter(odd) !== ((ks3 >>> 31) & 1)) continue

    let s: Crypto1State = { odd, even: 0 }
    let match = true
    let ks = ks3 << 1
    const evenBits: number[] = []

    for (let bit = 1; bit < 32; bit++) {
      const fb = lfsr_feedback(s.odd, s.even)
      const ev = fb ^ ((input >>> (bit - 1)) & 1)
      evenBits.push(ev)
      s.even = ((s.even << 1) | ev) >>> 0
      const tmp = s.odd
      s.odd = s.even
      s.even = tmp
      ks = ks << 1
      if (filter(s.odd) !== ((ks3 >>> (31 - bit)) & 1)) {
        match = false
        break
      }
    }

    if (match) {
      states.push({ odd, even: s.even >>> 0 })
    }
  }

  return states
}

// ---- Recovery: lfsr_recovery64 (Nested / mfkey64) ----

export function lfsrRecovery64(ks2: number, ks3: number): Crypto1State[] {
  const states: Crypto1State[] = []
  const candidates = lfsrRecovery32(ks2, 0)

  for (const cand of candidates) {
    const s: Crypto1State = { odd: cand.odd, even: cand.even }
    let valid = true

    for (let bit = 0; bit < 32; bit++) {
      const ksBit = (ks3 >>> bit) & 1
      const outBit = lfsrStep(s, 0)
      if (outBit !== ksBit) {
        valid = false
        break
      }
    }

    if (valid) {
      states.push(cand)
    }
  }

  return states
}

// ---- Crypto1 auth helpers ----

export function crypto1Init(s: Crypto1State, uid: number, nt: number): void {
  crypto1Word(s, uid ^ nt, false)
}

export function keyFromState(s: Crypto1State, uid: number, nt: number): bigint {
  lfsrRollbackWord(s, 0, false)
  lfsrRollbackWord(s, 0, false)
  lfsrRollbackWord(s, uid ^ nt, false)
  return stateToKey(s)
}
