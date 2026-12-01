/**
 * 检查 public/wasm 与 public/wasm-rs 的产物是否就位。
 *
 * 这两个目录是构建产物，不入库（见 .gitignore）。clone 下来直接 dev / build
 * 时它们是空的，而 vite 不会因此报错 —— public/ 少几个文件而已 —— 结果是
 * 打出来的包里没有 wasm：页面上的密钥恢复静默降级成 JS 回落，或者干脆报错。
 *
 * 用不存在的产物构建过一次，比构建失败更麻烦。所以这里显式拦一下。
 *
 * 用法：
 *   node scripts/check-wasm.mjs          缺失即失败（build 用）
 *   node scripts/check-wasm.mjs --warn   只警告，退出码 0（dev 用，缺产物仍可调 UI）
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const warnOnly = process.argv.includes('--warn')

const required = [
  { path: 'public/wasm/crypto1.js', minBytes: 5000, mustBeEsModule: true },
  { path: 'public/wasm/crypto1.wasm', wasm: true },
  { path: 'public/wasm-rs/mfcrypto.js', minBytes: 1000 },
  { path: 'public/wasm-rs/mfcrypto_bg.wasm', wasm: true },
]

const problems = []

for (const f of required) {
  const p = join(root, f.path)
  if (!existsSync(p)) {
    problems.push(`${f.path} 不存在`)
    continue
  }

  const buf = readFileSync(p)

  if (f.wasm) {
    if (buf.length < 12 || buf.readUInt32BE(0) !== 0x0061736d) {
      problems.push(`${f.path} 不是合法 wasm`)
    } else if (buf.length < 10000) {
      problems.push(`${f.path} 体积异常：${buf.length} 字节`)
    }
    continue
  }

  const src = buf.toString('utf8')
  if (src.length < f.minBytes) {
    problems.push(`${f.path} 体积异常：${src.length} 字节`)
  }
  // 早期产物是经典脚本（var CryptoModule=...），前端用 import() 加载会语法错误。
  // 这种「旧产物」是最容易踩的坑，宁可在这里红。
  if (f.mustBeEsModule && !/\bexport\s+default\b/.test(src)) {
    problems.push(`${f.path} 不是 ES module —— 像是旧产物，重跑 npm run wasm:pull`)
  }
}

if (problems.length === 0) {
  console.log('✓ wasm 产物就位')
  process.exit(0)
}

console.error('✗ wasm 产物有问题：')
for (const p of problems) console.error('  - ' + p)
console.error('')
console.error('拉取最新一次成功的 CI 构建产物：')
console.error('  npm run wasm:pull')
console.error('或者本地自己编译（需要 emsdk / docker）：')
console.error('  bash wasm/build.sh && (cd wasm-rs && wasm-pack build --target web --release --out-dir ../public/wasm-rs)')

if (warnOnly) {
  console.error('')
  console.error('（--warn 模式：继续启动，但 wasm 相关功能不可用）')
  process.exit(0)
}
process.exit(1)
