use wasm_bindgen::prelude::*;

// ============================================================
// Crypto-1 LFSR — faithful port of crapto1
// ============================================================

const LF_POLY_ODD: u32 = 0x29CE5C;
const LF_POLY_EVEN: u32 = 0x870804;

#[inline(always)]
fn parity32(mut x: u32) -> u32 {
    x ^= x >> 16;
    x ^= x >> 8;
    x ^= x >> 4;
    x &= 0xf;
    (0x6996u32 >> x) & 1
}

#[inline(always)]
fn parity8(x: u8) -> u32 {
    let mut v = x as u32;
    v ^= v >> 4;
    v &= 0xf;
    (0x6996u32 >> v) & 1
}

// 20-bit filter function (f20) — computed inline, no LUT
#[inline(always)]
fn shr_safe(val: u32, shift: u32) -> u32 {
    if shift >= 32 { 0 } else { val >> shift }
}

#[inline(always)]
fn filter(st: u32) -> u32 {
    let x = ((st >> 1) & 0xf)
        | ((st >> 2) & 0xf0)
        | ((st >> 3) & 0xf00)
        | ((st >> 4) & 0xf000)
        | ((st >> 5) & 0xf0000);
    let mut f;
    f = shr_safe(0xf22c0, (x & 0xf) << 1) & 3;
    f = shr_safe(0x6c9c0, (((x >> 4) & 0xf) | (f << 4)) << 1) & 3;
    f = shr_safe(0x3c8b0, (((x >> 8) & 0xf) | (f << 4)) << 1) & 3;
    f = shr_safe(0x3e8d0, (((x >> 12) & 0xf) | (f << 4)) << 1) & 3;
    shr_safe(0xa23e8, (((x >> 16) & 0xf) | (f << 4)) << 1) & 1
}

#[derive(Clone, Copy)]
struct Crypto1 {
    odd: u32,
    even: u32,
}

impl Crypto1 {
    fn from_key(key: u64) -> Self {
        let mut odd = 0u32;
        let mut even = 0u32;
        let mut i = 47i32;
        while i > 0 {
            odd = (odd << 1) | ((key >> i as u64) & 1) as u32;
            i -= 2;
        }
        i = 46;
        while i >= 0 {
            even = (even << 1) | ((key >> i as u64) & 1) as u32;
            i -= 2;
        }
        Crypto1 { odd, even }
    }

    fn to_key(&self) -> u64 {
        let mut key = 0u64;
        for i in (0..24).rev() {
            key = (key << 1) | ((self.odd >> i) & 1) as u64;
            key = (key << 1) | ((self.even >> i) & 1) as u64;
        }
        key
    }

    #[inline(always)]
    fn feedback(&self) -> u32 {
        parity32((self.odd & LF_POLY_ODD) ^ (self.even & LF_POLY_EVEN))
    }

    #[inline(always)]
    fn bit(&mut self, input: u32, is_enc: bool) -> u32 {
        let ret = filter(self.odd);
        let enc_bit = if is_enc { ret } else { 0 };
        let fb = self.feedback() ^ (input & 1) ^ enc_bit;
        self.even = (self.even << 1) | fb;
        core::mem::swap(&mut self.odd, &mut self.even);
        ret
    }

    fn word(&mut self, input: u32, is_enc: bool) -> u32 {
        let mut ret = 0u32;
        for i in 0..32 {
            ret |= self.bit((input >> i) & 1, is_enc) << i;
        }
        ret
    }

    fn byte(&mut self, input: u8, is_enc: bool) -> u8 {
        let mut ret = 0u8;
        for i in 0..8 {
            ret |= (self.bit(((input as u32) >> i) & 1, is_enc) as u8) << i;
        }
        ret
    }

    fn rollback_bit(&mut self, input: u32, is_enc: bool) -> u32 {
        core::mem::swap(&mut self.odd, &mut self.even);
        let bit = self.even & 1;
        self.even >>= 1;
        let fb = self.feedback();
        let out = filter(self.odd);
        let enc_bit = if is_enc { out } else { 0 };
        self.even |= (bit ^ fb ^ (input & 1) ^ enc_bit) << 23;
        out
    }

    fn rollback_word(&mut self, input: u32, is_enc: bool) -> u32 {
        let mut ret = 0u32;
        for i in (0..32).rev() {
            ret |= self.rollback_bit((input >> i) & 1, is_enc) << i;
        }
        ret
    }
}

// PRNG (nonce LFSR)
#[inline(always)]
fn prng_successor(mut x: u32, n: u32) -> u32 {
    for _ in 0..n {
        let bit = ((x >> 15) ^ (x >> 13) ^ (x >> 12) ^ (x >> 10)) & 1;
        x = (x << 1) | bit;
    }
    x
}

// ============================================================
// WASM exports — benchmark entry points
// ============================================================

/// Benchmark: verify N candidate states against nonce data.
/// Returns the number of candidates checked (for timing).
#[wasm_bindgen]
pub fn bench_verify(
    key_hex: u64,
    uid: u32,
    num_nonces: u32,
    num_odd: u32,
    num_even: u32,
) -> u64 {
    // Generate nonces from key
    let key = key_hex;
    let mut nonces = Vec::with_capacity(num_nonces as usize);
    let mut rng = 0xDEAD_BEEFu32;
    for _ in 0..num_nonces {
        // Simple LCG for deterministic "random" nonces
        rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
        let nt = rng;
        let mut s = Crypto1::from_key(key);
        s.word(uid ^ nt, false);
        let mut par = 0u8;
        for b in 0..4 {
            let nt_byte = ((nt >> (24 - b * 8)) & 0xff) as u8;
            let ks_byte = s.byte(0, false);
            par |= ((parity8(nt_byte) ^ parity8(ks_byte)) as u8 & 1) << (3 - b);
        }
        nonces.push((nt, par));
    }

    // Build candidates: correct state + noise
    let correct = Crypto1::from_key(key);
    let mut odds = Vec::with_capacity(num_odd as usize);
    let mut evens = Vec::with_capacity(num_even as usize);

    odds.push(correct.odd);
    evens.push(correct.even);

    rng = 0xCAFE_BABEu32;
    for _ in 1..num_odd {
        rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
        odds.push(rng & 0xFFFFFF);
    }
    for _ in 1..num_even {
        rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
        evens.push(rng & 0xFFFFFF);
    }

    // Shuffle (Fisher-Yates with LCG)
    rng = 0x1337_7331;
    for i in (1..odds.len()).rev() {
        rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
        let j = (rng as usize) % (i + 1);
        odds.swap(i, j);
    }
    for i in (1..evens.len()).rev() {
        rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
        let j = (rng as usize) % (i + 1);
        evens.swap(i, j);
    }

    let test_nonces = &nonces[..core::cmp::min(4, nonces.len())];
    let deep_nonces = &nonces[4..core::cmp::min(24, nonces.len())];

    let mut checked = 0u64;
    let mut _found_key = 0u64;

    'outer: for &o in &odds {
        for &e in &evens {
            checked += 1;
            let cand_key = Crypto1 { odd: o, even: e }.to_key();

            // Quick reject with first 4 nonces
            let mut ok = true;
            for &(nt, par_expected) in test_nonces {
                let mut sc = Crypto1::from_key(cand_key);
                sc.word(uid ^ nt, false);
                let mut par = 0u8;
                for b in 0..4u32 {
                    let nt_byte = ((nt >> (24 - b * 8)) & 0xff) as u8;
                    let ks_byte = sc.byte(0, false);
                    par |= ((parity8(nt_byte) ^ parity8(ks_byte)) as u8 & 1) << (3 - b);
                }
                if par != par_expected {
                    ok = false;
                    break;
                }
            }
            if !ok { continue; }

            // Deep verify
            for &(nt, par_expected) in deep_nonces {
                let mut sc = Crypto1::from_key(cand_key);
                sc.word(uid ^ nt, false);
                let mut par = 0u8;
                for b in 0..4u32 {
                    let nt_byte = ((nt >> (24 - b * 8)) & 0xff) as u8;
                    let ks_byte = sc.byte(0, false);
                    par |= ((parity8(nt_byte) ^ parity8(ks_byte)) as u8 & 1) << (3 - b);
                }
                if par != par_expected {
                    ok = false;
                    break;
                }
            }
            if ok {
                _found_key = cand_key;
                break 'outer;
            }
        }
    }

    checked
}

/// mfkey32: recover key from two auth sessions
#[wasm_bindgen]
pub fn mfkey32(uid: u32, nt0: u32, nr0: u32, ar0: u32, nt1: u32, nr1: u32, ar1: u32) -> i64 {
    let p64 = prng_successor(nt0, 64);
    let p64b = prng_successor(nt1, 64);
    let ks2 = ar0 ^ p64;

    // Try all odd states matching first filter bit
    for odd in 0..(1u32 << 24) {
        if filter(odd) != ((ks2 >> 31) & 1) {
            continue;
        }

        let mut s = Crypto1 { odd, even: 0 };
        let mut valid = true;

        for bit in 1..32u32 {
            let target = (ks2 >> (31 - bit)) & 1;
            let fb = s.feedback();
            let in_bit = if bit > 0 { (0 >> (bit - 1)) & 1 } else { 0 };
            s.even = (s.even << 1) | (fb ^ in_bit);
            core::mem::swap(&mut s.odd, &mut s.even);
            if filter(s.odd) != target {
                valid = false;
                break;
            }
        }
        if !valid { continue; }

        // Rollback to get key
        let mut tmp = s;
        tmp.rollback_word(0, false);
        tmp.rollback_word(nr0, true);
        tmp.rollback_word(uid ^ nt0, false);
        let candidate = tmp.to_key();

        // Verify with second auth
        let mut verify = Crypto1::from_key(candidate);
        verify.word(uid ^ nt1, false);
        verify.word(nr1, true);
        let test_ar = verify.word(0, false) ^ p64b;
        if test_ar == ar1 {
            return candidate as i64;
        }
    }

    -1
}

/// PRNG successor (for JS interop)
#[wasm_bindgen]
pub fn prng_succ(x: u32, n: u32) -> u32 {
    prng_successor(x, n)
}
