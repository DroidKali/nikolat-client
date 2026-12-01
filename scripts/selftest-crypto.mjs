/**
 * 密码学自检：编译出来的 wasm 是不是「算得对」，而不只是「编译通过」。
 *
 * 起因是一次真实的翻车：CI 全绿、产物齐全、bundle 也打出来了，但运行时的
 * wasm 调用路径被 tree-shake 掉了，一行都没生效。另一次是 nested_recover
 * 里顺手写了 `lfsr != 0xFFFFFFFFFFFF`，把最常见的默认密钥全 F 当成退化值
 * 过滤掉了 —— 编译毫无问题，用起来永远「找不到密钥」。
 *
 * 所以这个脚本在 build 阶段做一次闭环：
 *
 *   key + uid + nt  --crypto1_keystream-->  ks
 *   nt_enc = nt ^ ks
 *   uid, nt, nt_enc --nested_recover-->  候选集合
 *   断言 key 在候选集合里
 *
 * 正反用的是同一个模块，验证的是「反推与被反推自洽」——位序、回滚、
 * 过滤条件任何一处跑偏，候选里都不会出现原密钥。
 *
 * 用法：node scripts/selftest-crypto.mjs
 * 前置：public/wasm/crypto1.{js,wasm} 已存在（CI 里由 wasm-c job 提供）
 */
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// WASM_DIR 允许指向任意一份产物（比如从 CI 下载的 dist），方便本地复验
const wasmDir = process.env.WASM_DIR
  ? resolve(process.env.WASM_DIR)
  : join(root, 'public', 'wasm')

// emscripten 的 web 分支会摸 window / document，node 里补个最小桩
globalThis.window = globalThis
globalThis.document = {
  currentScript: { src: 'file:///selftest' },
  createElement: () => ({ style: {} }),
  head: { appendChild() {} },
  getElementById: () => null,
  addEventListener() {},
}

/** emscripten 产物是 ES module，但 node 按扩展名判断，所以先落一个 .mjs 副本 */
async function loadModule() {
  const src = join(wasmDir, 'crypto1.js')
  const tmp = join(tmpdir(), `crypto1-selftest-${process.pid}.mjs`)
  writeFileSync(tmp, readFileSync(src))
  try {
    const { default: factory } = await import(pathToFileURL(tmp).href)
    const bytes = readFileSync(join(wasmDir, 'crypto1.wasm'))
    // 这个 emscripten 版本不认 Module.wasmBinary，认 instantiateWasm 钩子
    return await factory({
      instantiateWasm(imports, successCallback) {
        WebAssembly.instantiate(bytes, imports).then(({ instance }) => successCallback(instance))
        return {}
      },
    })
  } finally {
    unlinkSync(tmp)
  }
}

const mod = await loadModule()

for (const fn of ['_crypto1_keystream', '_nested_recover', '_nested_key_hi', '_nested_key_lo', '_mfkey32']) {
  if (typeof mod[fn] !== 'function') {
    throw new Error(`crypto1.wasm 没导出 ${fn.slice(1)}：编译参数或 KEEPALIVE 掉了`)
  }
}

const hex = (k) => BigInt(k).toString(16).padStart(12, '0')

const cases = [
  { uid: 0xa13e4902, key: 0xffffffffffffn, nt: 0x5a5a5a5a, note: '全 F · 最常见默认密钥' },
  { uid: 0x12345678, key: 0xa0a1a2a3a4a5n, nt: 0x11223344, note: 'MIFARE 默认密钥 A' },
  { uid: 0xdeadbeef, key: 0x4d3a99c351ddn, nt: 0xcafebabe, note: 'crapto1 测试向量' },
  { uid: 0x00000001, key: 0x000000000001n, nt: 0x00000000, note: '下边界' },
  { uid: 0xffffffff, key: 0xfffffffffffen, nt: 0xffffffff, note: '上边界' },
]

let failed = 0
for (const c of cases) {
  const ks = mod._crypto1_keystream(c.key, (c.uid ^ c.nt) >>> 0) >>> 0
  const ntEnc = (c.nt ^ ks) >>> 0

  const t0 = performance.now()
  const count = mod._nested_recover(c.uid >>> 0, c.nt >>> 0, ntEnc)
  const ms = performance.now() - t0

  if (count <= 0) {
    failed++
    console.log(`✗ uid=${hex(c.uid)} nt=${c.nt.toString(16).padStart(8, '0')} 候选为空  [${c.note}]`)
    continue
  }

  // 候选是 2^18 量级，这是算法性质，不是缺陷；这里只要求原密钥在里面
  let hit = false
  for (let i = 0; i < count; i++) {
    const hi = mod._nested_key_hi(i) >>> 0
    const lo = mod._nested_key_lo(i) >>> 0
    if (((BigInt(hi & 0xffff) << 32n) | BigInt(lo)) === (c.key & 0xffffffffffffn)) {
      hit = true
      break
    }
  }

  if (!hit) failed++
  console.log(
    `${hit ? '✓' : '✗'} uid=${hex(c.uid)} nt=${c.nt.toString(16).padStart(8, '0')} ` +
    `key=${hex(c.key)} 候选=${String(count).padStart(6)} ${ms.toFixed(0)}ms  [${c.note}]`,
  )
}

// mfkey32 的冒烟测试：同一 nt 的两组 (nr, ar) 应还原出同一个密钥
{
  const uid = 0x12345678
  const nt = 0x11223344
  const key = 0xffffffffffffn
  // 用 crypto1_keystream 无法造 (nr, ar)，这里只确认函数可调用且参数不炸
  const r = mod._mfkey32(uid, nt, 0, 0, 0, 0)
  if (typeof r !== 'bigint') throw new Error('mfkey32 返回值不是 BigInt，i64 会被截断')
  console.log(`✓ mfkey32 可调用，返回类型 BigInt（结果 ${r}，输入的 nr/ar 全是 0 时没命中属正常）`)
}

if (failed) {
  console.error(`\n${failed}/${cases.length} 个用例没命中 —— nested_recover 实现有问题`)
  process.exit(1)
}
console.log(`\n${cases.length}/${cases.length} 全部命中`)
