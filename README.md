# nikolat-client

your NikolaT reader speaks BLE. the WeChat mini program is dead. this is what replaces it.

Mifare Classic read / write / crack — in a browser tab.
no cloud decrypt. no mini program. no vendor lock-in.

## what

| path | is |
|---|---|
| `src/lib/ble/` | Web Bluetooth — connect, send commands, parse frames |
| `src/lib/crypto/` | Crypto-1 attacks — darkside, nested, static nested, hardnested |
| `src/lib/protocol/` | NikolaT BLE protocol — 50+ command codes, frame parser |
| `src/lib/wallet/` | card dump storage — IndexedDB, import/export |
| `src/pages/` | the UI — device, read, write, crack, wallet, settings |
| `wasm/` | C → WASM — PM3 crapto1 + hardnested, Emscripten pthread |
| `wasm-rs/` | Rust → WASM — clean-room Crypto-1, wasm-bindgen, no SharedArrayBuffer |
| `public/bench.html` | WASM benchmark page — C vs Rust vs JS, works on phone |

## run

```
npm install
npm run dev
```

open `localhost:5173`. pair your NikolaT over Bluetooth. read, write, crack.

needs Chrome / Edge (Web Bluetooth API). Firefox doesn't do BLE.

## attacks

| attack | how | speed (WASM) |
|---|---|---|
| **fchk** | dictionary — try known keys | instant |
| **darkside** | mfkey32 — recover key from failed auth | <1s |
| **nested** | mfkey64 — known key → unknown key via nonce distance | <1s |
| **static nested** | weak PRNG → recover from static nonces | <1s |
| **hardnested** | bitflip analysis + brute force 2^20 candidates | ~5-30s |

all crypto runs client-side. no key leaves the browser.

## wasm

two implementations, pick one:

| | C (Emscripten) | Rust (wasm-bindgen) |
|---|---|---|
| brute-force | **4,100K** pairs/s | 2,900K pairs/s |
| prng_succ | **15,000K** ops/s | 14,000K ops/s |
| binary size | 83 KB | **27 KB** |
| SharedArrayBuffer | required | not needed |
| dependencies | PM3 stubs | zero |

native ARM64: 5,400K pairs/s. JS baseline: 713K pairs/s.

rebuild C WASM:
```
cd wasm && bash build.sh
```

rebuild Rust WASM:
```
cd wasm-rs && wasm-pack build --target web --release --out-dir ../public/wasm-rs
```

benchmark:
```
open http://localhost:5173/bench.html
```

## protocol

```
BLE service 0000AE00    write → AE01    notify ← AE02
```

frames are `[CMD, LEN, ...DATA]`. 50+ commands — auth, read, write, darkside collect, nested collect, hardnested nonces. see `src/lib/protocol/commands.ts`.

## why

NikolaT 是个不错的读卡器。配套的微信小程序不行——密钥解密要上传云端，功能受限，随时可能下线。

所以自己写一个。

MIT.
