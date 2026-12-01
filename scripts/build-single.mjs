/**
 * Post-build: embed WASM files as base64 into the single HTML file.
 *
 * The C WASM Emscripten loader fetches crypto1.wasm via locateFile().
 * We inject a Service Worker shim that intercepts the fetch and returns
 * the embedded data. For the Rust WASM, wasm-bindgen's init() accepts
 * a BufferSource directly.
 *
 * Simpler approach: inject the WASM bytes as base64 globals, patch the
 * loader to use them instead of fetching.
 */
import { readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')

const htmlPath = join(root, 'dist-single', 'index.html')
let html = readFileSync(htmlPath, 'utf8')

// Read WASM files
const cWasm = readFileSync(join(root, 'public', 'wasm', 'crypto1.wasm'))
const cJs = readFileSync(join(root, 'public', 'wasm', 'crypto1.js'), 'utf8')
const rsWasm = readFileSync(join(root, 'public', 'wasm-rs', 'mfcrypto_bg.wasm'))
const rsJs = readFileSync(join(root, 'public', 'wasm-rs', 'mfcrypto.js'), 'utf8')

const cWasmB64 = cWasm.toString('base64')
const rsWasmB64 = rsWasm.toString('base64')
// Rust 版没有像 C 版那样内联成 <script>（它是 ES module，内联了也用不了），
// 这里把源码转成 base64 交给运行时，由 wasm-loader 还原成 blob URL 再 import。
const rsJsB64 = Buffer.from(rsJs, 'utf8').toString('base64')

// Build an inline script that:
// 1. Makes WASM bytes available as globals
// 2. Provides CryptoModule (C/Emscripten) patched to use embedded WASM
// 3. Provides the Rust wasm-bindgen init with embedded WASM
const embedScript = `
<script>
// === Embedded WASM (base64) ===
window.__WASM_C_B64 = "${cWasmB64}";
window.__WASM_RS_B64 = "${rsWasmB64}";
window.__RS_JS_B64 = "${rsJsB64}";

window.__wasmFromB64 = function(b64) {
  var bin = atob(b64);
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
};

// Patch fetch to intercept WASM file requests
var _origFetch = window.fetch;
window.fetch = function(input, init) {
  var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
  if (url.indexOf('crypto1.wasm') !== -1) {
    var buf = window.__wasmFromB64(window.__WASM_C_B64);
    return Promise.resolve(new Response(buf, {
      status: 200,
      headers: { 'Content-Type': 'application/wasm' }
    }));
  }
  if (url.indexOf('mfcrypto_bg.wasm') !== -1) {
    var buf2 = window.__wasmFromB64(window.__WASM_RS_B64);
    return Promise.resolve(new Response(buf2, {
      status: 200,
      headers: { 'Content-Type': 'application/wasm' }
    }));
  }
  return _origFetch.apply(this, arguments);
};
</script>
`

// Also embed the C Emscripten JS loader and Rust JS loader
// The C loader is loaded via dynamic <script> tag in wasm-loader.ts
// We need to make window.CryptoModule available
const cLoaderScript = `
<script>
// === C WASM Emscripten Loader (embedded) ===
${cJs}
</script>
`

// Inject before closing </head>
html = html.replace('</head>', embedScript + cLoaderScript + '</head>')

// Write final single file
writeFileSync(htmlPath, html)

const sizeKB = (Buffer.byteLength(html) / 1024).toFixed(0)
console.log(`✓ dist-single/index.html — ${sizeKB} KB (single file, WASM embedded)`)
console.log(`  C WASM: ${(cWasm.length / 1024).toFixed(0)} KB → ${(cWasmB64.length / 1024).toFixed(0)} KB base64`)
console.log(`  Rust WASM: ${(rsWasm.length / 1024).toFixed(0)} KB → ${(rsWasmB64.length / 1024).toFixed(0)} KB base64`)
