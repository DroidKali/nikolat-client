import { useRef, useEffect } from 'react'

export interface LogEntry {
  time: number
  level: 'info' | 'success' | 'error' | 'warn'
  message: string
}

interface Props {
  entries: LogEntry[]
}

const levelColors: Record<string, string> = {
  info: 'text-[var(--info)]',
  success: 'text-[var(--success)]',
  error: 'text-[var(--error)]',
  warn: 'text-[var(--warning)]',
}

const levelIcons: Record<string, string> = {
  info: '·',
  success: '+',
  error: '!',
  warn: '~',
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function AttackLog({ entries }: Props) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const box = scrollRef.current
    if (!box) return
    // 只在「本来就贴着底部」时才跟随。用户往上翻看历史日志时别把他拽回来 ——
    // 之前是无条件 scrollIntoView，翻两行就被弹回底部。
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 48
    if (nearBottom) bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [entries.length])

  return (
    <div
      ref={scrollRef}
      className="rounded-lg border border-[var(--border)] bg-[var(--bg-deep)] h-64 overflow-y-auto p-3 font-mono text-xs leading-5"
      role="log"
      aria-live="polite"
      aria-label="攻击日志"
    >
      {entries.length === 0 && (
        <span className="text-[var(--text-muted)]">等待中...</span>
      )}
      {entries.map((entry, i) => (
        <div key={i} className="flex gap-2">
          <span className="text-[var(--text-muted)] flex-shrink-0">{formatTime(entry.time)}</span>
          <span className={`flex-shrink-0 w-3 text-center ${levelColors[entry.level]}`}>{levelIcons[entry.level]}</span>
          <span className={levelColors[entry.level]}>{entry.message}</span>
        </div>
      ))}
      <div ref={bottomRef} />
    </div>
  )
}
