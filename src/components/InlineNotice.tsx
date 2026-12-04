import type { ReactNode } from 'react'

/**
 * 一行式提示条：表格上方的「刚才那次编辑没保存」、写卡完成后的警告。
 *
 * 之前这些信息要么没有（编辑失败静默丢弃），要么塞进 12px 的灰色小字里
 * （写卡完成那一行），用户基本看不见。统一成一个有边框、有图标、有语义色的块。
 */
export function InlineNotice({
  tone = 'warn',
  children,
}: {
  tone?: 'warn' | 'error' | 'info'
  children: ReactNode
}) {
  const palette = {
    warn: 'border-[var(--warning)]/40 bg-[var(--warning)]/10 text-[var(--warning)]',
    error: 'border-[var(--error)]/40 bg-[var(--error)]/10 text-[var(--error)]',
    info: 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-dim)]',
  }[tone]

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed ${palette}`}
    >
      <span aria-hidden="true" className="mt-px font-mono">
        {tone === 'error' ? '✕' : tone === 'warn' ? '!' : '·'}
      </span>
      <span>{children}</span>
    </div>
  )
}
