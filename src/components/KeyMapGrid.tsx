import { useState, useCallback } from 'react'
import type { KeyMap, SectorKeys } from '@/lib/types'

interface Props {
  keyMap: KeyMap
  totalSectors: number
  onKeyEdit?: (sector: number, type: 'A' | 'B', key: string) => void
  inProgress?: Set<number>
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
    : 'text-[var(--error)]/60'

  return (
    <button
      onClick={onClick}
      className={`${bg} ${textColor} border rounded px-1 sm:px-1.5 py-0.5 text-[10px] font-mono hover:brightness-125 transition-all min-w-[68px] sm:min-w-[80px] text-center truncate`}
      title={value ?? 'Unknown'}
    >
      {value ?? '????????????'}
    </button>
  )
}

export function KeyMapGrid({ keyMap, totalSectors, onKeyEdit, inProgress }: Props) {
  const [editing, setEditing] = useState<{ sector: number; type: 'A' | 'B' } | null>(null)
  const [editValue, setEditValue] = useState('')

  const startEdit = useCallback((sector: number, type: 'A' | 'B', current: string | null) => {
    if (!onKeyEdit) return
    setEditing({ sector, type })
    setEditValue(current ?? '')
  }, [onKeyEdit])

  const commitEdit = useCallback(() => {
    if (editing && onKeyEdit && /^[0-9a-fA-F]{12}$/.test(editValue)) {
      onKeyEdit(editing.sector, editing.type, editValue.toLowerCase())
    }
    setEditing(null)
  }, [editing, editValue, onKeyEdit])

  const sectors = Array.from({ length: totalSectors }, (_, i) => i)

  const foundA = sectors.filter(s => keyMap[s]?.keyA).length
  const foundB = sectors.filter(s => keyMap[s]?.keyB).length

  return (
    <div>
      <div className="flex items-center gap-4 mb-3 text-xs text-[var(--text-dim)]">
        <span>Key A: <span className="text-[var(--success)]">{foundA}</span>/{totalSectors}</span>
        <span>Key B: <span className="text-[var(--success)]">{foundB}</span>/{totalSectors}</span>
        <span>Total: <span className="text-[var(--primary)]">{foundA + foundB}</span>/{totalSectors * 2}</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-[var(--bg-elevated)] text-[var(--text-muted)]">
              <th className="px-3 py-2 text-left w-16">Sector</th>
              <th className="px-3 py-2 text-left">Key A</th>
              <th className="px-3 py-2 text-left">Key B</th>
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
                        className="bg-[var(--bg-deep)] border border-[var(--primary)] rounded px-2 py-0.5 text-xs text-[var(--primary)] w-24 font-mono outline-none"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onBlur={commitEdit}
                        onKeyDown={(e) => e.key === 'Enter' && commitEdit()}
                        maxLength={12}
                        autoFocus
                      />
                    ) : (
                      <KeyCell value={keys.keyA} onClick={() => startEdit(s, 'A', keys.keyA)} inProgress={isInProgress} />
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    {editKey === 'B' ? (
                      <input
                        className="bg-[var(--bg-deep)] border border-[var(--primary)] rounded px-2 py-0.5 text-xs text-[var(--primary)] w-24 font-mono outline-none"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onBlur={commitEdit}
                        onKeyDown={(e) => e.key === 'Enter' && commitEdit()}
                        maxLength={12}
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
