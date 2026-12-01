/**
 * Post-build: 把两个 wasm 引擎塞进单文件 HTML。
 *
 * 生产构建里 wasm 是按路径加载的（/wasm/crypto1.js、/wasm-rs/mfcrypto.js），
 * 单文件版没有这些路径，所以把「JS 胶水源码」和「wasm 字节」都转成 base64
 * 内联，运行时由 wasm-loader 还原成 blob URL 再 import。
 *
 * 注意 C 版现在是 EXPORT_ES6 构建，是 ES module，不能像以前那样用
 * <script>${cJs}</script> 内联（classic script 里出现 export 是语法错误）。
 */
import { readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')

const htmlPath = join(root, 'dist-single', 'index.html')
let html = readFileSync(htmlPath, 'utf8')

const cWasm = readFileSync(join(root, 'public', 'wasm', 'crypto1.wasm'))
const cJs = readFileSync(join(root, 'public', 'wasm', 'crypto1.js'), 'utf8')
const rsWasm = readFileSync(join(root, 'public', 'wasm-rs', 'mfcrypto_bg.wasm'))
const rsJs = readFileSync(join(root, 'public', 'wasm-rs', 'mfcrypto.js'), 'utf8')

const cWasmB64 = cWasm.toString('base64')
const cJsB64 = Buffer.from(cJs, 'utf8').toString('base64')
const rsWasmB64 = rsWasm.toString('base64')
const rsJsB64 = Buffer.from(rsJs, 'utf8').toString('base64')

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

// 注入到 </head> 之前
html = html.replace('</head>', embedScript + '</head>')

writeFileSync(htmlPath, html)

const kb = (n) => (n / 1024).toFixed(0)
const sizeKB = kb(Buffer.byteLength(html))
console.log(`✓ dist-single/index.html — ${sizeKB} KB (single file, WASM embedded)`)
console.log(`  C    js ${kb(cJs.length)} KB → ${kb(cJsB64.length)} KB b64 · wasm ${kb(cWasm.length)} KB → ${kb(cWasmB64.length)} KB b64`)
console.log(`  Rust js ${kb(rsJs.length)} KB → ${kb(rsJsB64.length)} KB b64 · wasm ${kb(rsWasm.length)} KB → ${kb(rsWasmB64.length)} KB b64`)
