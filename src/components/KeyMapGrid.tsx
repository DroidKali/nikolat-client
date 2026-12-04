import { useState, useCallback } from 'react'
import type { KeyMap, SectorKeys } from '@/lib/types'
import { InlineNotice } from './InlineNotice'

interface Props {
  keyMap: KeyMap
  totalSectors: number
  onKeyEdit?: (sector: number, type: 'A' | 'B', key: string) => void
  inProgress?: Set<number>
}

/** 只留十六进制字符并截到 12 位：手机输入法会插空格/句号 */
function cleanKey(value: string): string {
  return value.replace(/[^0-9a-fA-F]/g, '').slice(0, 12)
}

function KeyCell({ value, onClick, inProgress }: { value: string | null; onClick: () => void; inProgress?: boolean }) {
  const bg = inProgress
    ? 'bg-[var(--warning)]/20 border-[var(--warning)]/40'
    : value
      ? 'bg-[var(--success)]/15 border-[var(--success)]/30'
      : 'bg-[var(--error)]/10 border-[var(--border)]'
  const textColor = inProgress
    ? 'text-[var(--warning)]'
    : value
      ? 'text-[var(--success)]'
      : 'text-[var(--text-muted)]'

  return (
    <button type="button"
      onClick={onClick}
      className={`${bg} ${textColor} border rounded px-1 sm:px-1.5 py-0.5 text-[13px] font-mono hover:brightness-125 transition-all w-full min-w-0 text-center truncate`}
      title={value ?? '还没有恢复出这个密钥'}
      aria-label={value ? `编辑密钥 ${value}` : '这个扇区的密钥还没恢复，点击可手动填写'}
    >
      {value ?? '????????????'}
    </button>
  )
}

export function KeyMapGrid({ keyMap, totalSectors, onKeyEdit, inProgress }: Props) {
  const [editing, setEditing] = useState<{ sector: number; type: 'A' | 'B' } | null>(null)
  const [editValue, setEditValue] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  const startEdit = useCallback((sector: number, type: 'A' | 'B', current: string | null) => {
    if (!onKeyEdit) return
    setEditing({ sector, type })
    setEditValue(current ?? '')
    setNotice(null)
  }, [onKeyEdit])

  const cancelEdit = useCallback(() => {
    setEditing(null)
    setEditValue('')
  }, [])

  const commitEdit = useCallback(() => {
    if (!editing) return
    if (!onKeyEdit) {
      cancelEdit()
      return
    }
    if (!/^[0-9a-fA-F]{12}$/.test(editValue)) {
      // 之前：非法输入直接关掉输入框，看起来保存成功，实际没写进去
      setNotice(
        `S${String(editing.sector).padStart(2, '0')} Key ${editing.type} 没有保存：密钥是 12 位十六进制，当前 ${editValue.length} 位。`,
      )
      cancelEdit()
      return
    }
    onKeyEdit(editing.sector, editing.type, editValue.toLowerCase())
    setNotice(null)
    cancelEdit()
  }, [editing, editValue, onKeyEdit, cancelEdit])

  const sectors = Array.from({ length: totalSectors }, (_, i) => i)

  const foundA = sectors.filter(s => keyMap[s]?.keyA).length
  const foundB = sectors.filter(s => keyMap[s]?.keyB).length

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-dim)]">
        <span>Key A: <span className="text-[var(--success)] tabular-nums">{foundA}</span>/{totalSectors}</span>
        <span>Key B: <span className="text-[var(--success)] tabular-nums">{foundB}</span>/{totalSectors}</span>
        <span>合计: <span className="text-[var(--primary)] tabular-nums">{foundA + foundB}</span>/{totalSectors * 2}</span>
      </div>

      {notice && <InlineNotice tone="warn">{notice}</InlineNotice>}

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-[var(--bg-elevated)] text-[var(--text-muted)]">
              <th scope="col" className="px-3 py-2 text-left w-16">扇区</th>
              <th scope="col" className="px-3 py-2 text-left">Key A</th>
              <th scope="col" className="px-3 py-2 text-left">Key B</th>
            </tr>
          </thead>
          <tbody>
            {sectors.map(s => {
              const keys: SectorKeys = keyMap[s] ?? { keyA: null, keyB: null }
              const isInProgress = inProgress?.has(s)
              const editKey = editing?.sector === s ? editing.type : null

              return (
                <tr key={s} className="border-t border-[var(--border)]/50 hover:bg-[var(--bg-elevated)]">
                  <td className="px-3 py-1.5 text-[var(--accent)] font-semibold font-mono">
                    S{s.toString().padStart(2, '0')}
                  </td>
                  <td className="px-3 py-1.5">
                    {editKey === 'A' ? (
                      <input
                        className="bg-[var(--bg-deep)] border border-[var(--primary)] rounded px-2 py-0.5 text-xs text-[var(--primary)] w-28 max-w-full font-mono outline-none"
                        value={editValue}
                        onChange={(e) => setEditValue(cleanKey(e.target.value))}
                        onBlur={commitEdit}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            commitEdit()
                          }
                          if (e.key === 'Escape') {
                            e.preventDefault()
                            cancelEdit()
                          }
                        }}
                        maxLength={12}
                        inputMode="text"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        aria-label={`S${s} Key A，12 位十六进制`}
                        autoFocus
                      />
                    ) : (
                      <KeyCell value={keys.keyA} onClick={() => startEdit(s, 'A', keys.keyA)} inProgress={isInProgress} />
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    {editKey === 'B' ? (
                      <input
                        className="bg-[var(--bg-deep)] border border-[var(--primary)] rounded px-2 py-0.5 text-xs text-[var(--primary)] w-28 max-w-full font-mono outline-none"
                        value={editValue}
                        onChange={(e) => setEditValue(cleanKey(e.target.value))}
                        onBlur={commitEdit}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            commitEdit()
                          }
                          if (e.key === 'Escape') {
                            e.preventDefault()
                            cancelEdit()
                          }
                        }}
                        maxLength={12}
                        inputMode="text"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        aria-label={`S${s} Key B，12 位十六进制`}
                        autoFocus
                      />
                    ) : (
                      <KeyCell value={keys.keyB} onClick={() => startEdit(s, 'B', keys.keyB)} inProgress={isInProgress} />
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
