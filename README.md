# nikolat-client

your NikolaT reader speaks BLE. the WeChat mini program is dead. this is what replaces it.

Mifare Classic read / write / crack — in a browser tab.
no cloud decrypt. no mini program. no vendor lock-in.

## what

```
src/
├── lib/
│   ├── ble/                 Web Bluetooth — pair, connect, send/receive
│   │   ├── connection.ts      BLE GATT transport (AE01 write, AE02 notify)
│   │   └── device.ts         NfcDevice — high-level API: auth, read, write, collect nonces
│   │
│   ├── protocol/            NikolaT command protocol
│   │   ├── commands.ts        50+ CMD codes, command frame builders
│   │   ├── parser.ts          frame parser — darkside, nested, hardnested response decode
│   │   └── mifare.ts          sector/block math, KEY_A / KEY_B
│   │
│   ├── crypto/              Crypto-1 attack solvers
│   │   ├── crapto1.ts         full LFSR — filter, clock, rollback, recovery
│   │   ├── solver.ts          darkside / nested / static nested / hardnested
│   │   ├── wasm-loader.ts     load WASM module, export mfkey32 / hardnested_solve / prng
│   │   └── worker.ts          Web Worker — run attacks off main thread
│   │
│   ├── wallet/              card dump storage
│   │   └── store.ts           IndexedDB CRUD, .bin / .json import/export
│   │
│   └── types.ts             DeviceInfo, TagType, AttackType, CryptoRequest/Response
│
├── pages/                   six pages
│   ├── DevicePage.tsx         connect & device info
│   ├── ReadCardPage.tsx       sector-by-sector dump
│   ├── WriteCardPage.tsx      write back to card
│   ├── KeyCrackPage.tsx       attack orchestrator — fchk → darkside → nested → hardnested
│   ├── WalletPage.tsx         saved dumps
│   └── SettingsPage.tsx       BLE name filter, default keys
│
└── components/              shared UI
    ├── HexViewer.tsx          sector data hex grid
    ├── KeyMapGrid.tsx         64-sector key status map
    ├── AttackLog.tsx          live attack progress log
    ├── DeviceStatus.tsx       connection indicator
    └── Layout.tsx             sidebar + topbar shell

wasm/                        C → WASM (Emscripten, PM3 crapto1 port)
wasm-rs/                     Rust → WASM (wasm-bindgen, clean-room)
public/bench.html            benchmark page — C vs Rust vs JS, works on phone
```

## 在线版

https://droidkali.github.io/nikolat-client/

每次 push main 自动构建并部署（`.github/workflows/pages.yml`）。base 路径取
`actions/configure-pages` 的 `base_path`，所以仓库改名、或者换到用户主页
（`xxx.github.io`，此时 base 是 `/`）都不用改代码。

代价是 `src/` 里**不能出现写死的 `/wasm/...` 绝对路径** —— 子路径部署下那会指向
站点根目录，直接 404。加载 wasm 一律走 `import.meta.env.BASE_URL`（见
`src/lib/crypto/wasm-loader.ts`）。

## run

```
npm install
npm run wasm:pull     # 拉取 CI 编译好的 wasm（产物不入库，见下）
npm run dev
```

open `localhost:5173`. pair your NikolaT over Bluetooth. read, write, crack.

needs Chrome / Edge (Web Bluetooth API). Firefox doesn't do BLE.

### wasm 产物

`public/wasm/`（C / Emscripten）和 `public/wasm-rs/`（Rust / wasm-bindgen）是构建
产物，**不入库**。它们曾经入过库，结果本地 dev 一直加载着过期版本，还在静默降级
—— 所以整目录忽略掉了。

两种获取方式，任选其一：

```
npm run wasm:pull     # 从最近一次成功的 CI 里下载，和 Release 用同一份构建
bash wasm/build.sh    # 本地编译，需要 emsdk 或 docker（C 版）
```

`npm run build` / `build:single` 会先跑 `scripts/check-wasm.mjs`：产物缺失、wasm
magic 不对、或者 `crypto1.js` 不是 ES module（旧产物），都会直接失败，而不是
打出一个没有 wasm 的包。`npm run dev` 只警告，不拦着。

CI 的 build job 会在编译完成后跑 `scripts/selftest-crypto.mjs`：用
`crypto1_keystream` 造样本、`nested_recover` 反推，断言原密钥出现在候选集合里。
编译通过 ≠ 算得对，这一步就是那道闸。


## attacks

| attack | how | speed (WASM) |
|---|---|---|
| **fchk** | dictionary — try known keys | instant |
| **darkside** | mfkey32 — recover key from failed auth | <1s |
| **nested** | mfkey64 — known key → unknown key via nonce distance | <1s |
| **static nested** | weak PRNG → recover from static nonces | <1s |
| **hardnested** | ⚠️ **未实现** — 缺 bitflip 表缩减，调用会明确报错 | — |

> hardnested 的 WASM 层（`wasm/src/api.c` 的 `hardnested_solve`）只做最后一步
> 笛卡尔积暴破，候选状态数组要由 TS 侧提供；而把 2^48 压到 2^20 的 bitflip 表缩减
> 尚未实现。所以现在点 hardnested 会直接告诉你“未实现”，不会静默返回空。

all crypto runs client-side. no key leaves the browser.

## wasm

two implementations, switch in ⚙️ 设置 → 加密引擎:

- `auto`（默认）— C 优先，C 加载失败才回落 Rust
- `c` — 全功能，单线程构建，普通静态托管就能跑（不需要 COOP/COEP）
- `rust` — 零依赖 27KB，但只导出 mfkey32 和 prng_succ；
  选它时 nested / nonce 距离 / hardnested 会直接报错，不会算出错误结果

哪些攻击真的走 wasm：

| 攻击 | 引擎 | 说明 |
|---|---|---|
| darkside | C → Rust → JS | mfkey32，两组 nonce 交叉验证 |
| nested | C | 每组 nonce 给 2^18 量级候选，多组求交集 |
| staticnested | C | 同上（`nested_recover`，参考 RRG `staticnested_1nt.c`） |
| hardnested | — | 缺 bitflip 表缩减，直接报错 |

nested 类的结果只有在候选唯一（length === 1）时才会被采用；多于一个候选时
UI 只提示「还需更多组 nonce」，不会拿 `keys[0]` 凑数 —— 错误的密钥会被写进
keyMap 然后拿去写卡，比没有密钥危险得多。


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

frame layout — 与小程序 `packetU8Buffer` 一致，**不是** `[CMD, LEN, ...DATA]`：

```
01 0B cmd status lenH lenL crcH crcL  payload…  17 04
      │      │            │                        └─ 包尾
      │      │            └─ CRC-16/CCITT-FALSE，覆盖含包尾的整帧，CRC 位先置 0
      │      └─ 数据长度，大端
      └─ status 0 = OK（0x67 读 OTP 特殊：102 = 成功）
```

50+ commands — auth, read, write, darkside collect, nested collect, hardnested nonces. see `src/lib/protocol/commands.ts`.

## why

NikolaT 是个不错的读卡器。配套的微信小程序不行——密钥解密要上传云端，功能受限，随时可能下线。

所以自己写一个。

MIT.
