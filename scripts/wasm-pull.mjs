/**
 * 把最新一次成功的 CI 编译产物拉进 public/。
 *
 * wasm 产物不入库，所以本地开发要先执行一次。CI 里的 wasm-c / wasm-rs 两个
 * job 产出的就是最终产物，和 Release 用的是同一份构建。
 *
 * 用法：npm run wasm:pull
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function gh(args, opts = {}) {
  return execFileSync('gh', args, { cwd: root, encoding: 'utf8', ...opts }).trim()
}

let runId
try {
  runId = gh([
    'run', 'list',
    '--workflow=ci.yml',
    '--status=success',
    '--limit=1',
    '--json', 'databaseId',
    '-q', '.[0].databaseId',
  ])
} catch (e) {
  console.error('调用 gh 失败。先确认已安装 GitHub CLI 并登录（gh auth status）。')
  console.error(String(e.message).split('\n')[0])
  process.exit(1)
}

if (!runId) {
  console.error('没有找到成功的 CI 运行 —— 先去 Actions 里跑一次，或本地编译。')
  process.exit(1)
}

console.log(`拉取 CI run ${runId} 的产物…`)

for (const [name, dir] of [['wasm-c', 'public/wasm'], ['wasm-rs', 'public/wasm-rs']]) {
  // gh run download 不会覆盖已存在的文件，会直接报 "file exists"，所以先清空。
  // 这两个目录里只有构建产物，没有手写内容。
  const abs = join(root, dir)
  rmSync(abs, { recursive: true, force: true })
  mkdirSync(abs, { recursive: true })

  execFileSync('gh', ['run', 'download', runId, '--name', name, '--dir', dir], {
    cwd: root,
    stdio: 'inherit',
  })
}

console.log('✓ 已写入 public/wasm 与 public/wasm-rs')
console.log('  校验：npm run wasm:check')
