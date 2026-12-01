/**
 * Post-build: 把两个 wasm 引擎塞进单文件 HTML。
 *
 * 生产构建里 wasm 是按路径加载的（/wasm/crypto1.js、/wasm-rs/mfcrypto.js），
 * 单文件版没有这些路径，所以把「JS 胶水源码」和「wasm 字节」都转成 base64
 * 内联，运行时由 wasm-loader 还原成 blob URL 再 import。
 *
 * 产物一律从 dist-single/ 读，不从 public/ 读 —— public/ 里是上一次构建留下的
 * 副本（而且已入库），拿它打包会把过期的 wasm 塞进发布件里。dist-single/ 是
 * 本次 vite 构建真实复制过去的东西。
 *
 * 注意 C 版是 EXPORT_ES6 构建，是 ES module，不能像以前那样用
 * <script>${cJs}</script> 内联（classic script 里出现 export 是语法错误）。
 */
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const dist = join(root, 'dist-single')

const htmlPath = join(dist, 'index.html')

/** 读取并做基本校验，缺文件或格式不对就直接失败，不要产出半成品 */
function readArtifact(relPath, { wasm = false } = {}) {
  const p = join(dist, relPath)
  if (!existsSync(p)) {
    throw new Error(`单文件构建缺少 ${relPath} —— vite 没把它复制到 dist-single/？`)
  }
  const buf = readFileSync(p)

  if (wasm) {
    if (buf.length < 12 || buf.readUInt32BE(0) !== 0x0061736d) {
      throw new Error(`${relPath} 不是合法 wasm`)
    }
    if (buf.length < 10000) {
      throw new Error(`${relPath} 体积异常：${buf.length} 字节`)
    }
  }
  return buf
}

const cWasm = readArtifact('wasm/crypto1.wasm', { wasm: true })
const cJs = readArtifact('wasm/crypto1.js').toString('utf8')
const rsWasm = readArtifact('wasm-rs/mfcrypto_bg.wasm', { wasm: true })
const rsJs = readArtifact('wasm-rs/mfcrypto.js').toString('utf8')

// C 版必须是 ES module：运行时是 await import() 进来的，classic script 会直接报错
if (!/\bexport\s+default\b/.test(cJs)) {
  throw new Error('wasm/crypto1.js 不是 ES module：EXPORT_ES6 没生效，单文件版会白屏')
}
if (!/\bexport\b/.test(rsJs)) {
  throw new Error('wasm-rs/mfcrypto.js 不是 ES module：wasm-bindgen 应输出 --target web')
}

const cWasmB64 = cWasm.toString('base64')
const cJsB64 = Buffer.from(cJs, 'utf8').toString('base64')
const rsWasmB64 = rsWasm.toString('base64')
const rsJsB64 = Buffer.from(rsJs, 'utf8').toString('base64')

let html = readFileSync(htmlPath, 'utf8')

const embedScript = `
<script>
// 两个引擎的 JS 胶水源码 + wasm 字节，全部 base64 内联。
// wasm-loader 用 globalThis 读，这里写 window 等价（主线程上两者同一个对象）。
window.__C_JS_B64 = "${cJsB64}";
window.__WASM_C_B64 = "${cWasmB64}";
window.__RS_JS_B64 = "${rsJsB64}";
window.__WASM_RS_B64 = "${rsWasmB64}";
</script>
`

html = html.replace('</head>', embedScript + '</head>')

// 注入后自检：四个常量都得在
for (const key of ['__C_JS_B64', '__WASM_C_B64', '__RS_JS_B64', '__WASM_RS_B64']) {
  if (!html.includes(`window.${key}`)) {
    throw new Error(`注入失败：HTML 里没有 window.${key}`)
  }
}

writeFileSync(htmlPath, html)

const kb = (n) => (n / 1024).toFixed(0)
console.log(`✓ dist-single/index.html — ${kb(Buffer.byteLength(html))} KB (single file, WASM embedded)`)
console.log(`  C    js ${kb(cJs.length)} KB → ${kb(cJsB64.length)} KB b64 · wasm ${kb(cWasm.length)} KB → ${kb(cWasmB64.length)} KB b64`)
console.log(`  Rust js ${kb(rsJs.length)} KB → ${kb(rsJsB64.length)} KB b64 · wasm ${kb(rsWasm.length)} KB → ${kb(rsWasmB64.length)} KB b64`)
