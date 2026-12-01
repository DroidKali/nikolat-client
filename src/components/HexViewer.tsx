import { useState, useCallback } from 'react'

interface Props {
  data: string[][]
  editable?: boolean
  onEdit?: (sector: number, block: number, value: string) => void
  highlightSectorTrailer?: boolean
  readStatus?: Record<string, 'ok' | 'fail' | 'none'>
}

function hexToAscii(hex: string): string {
  let ascii = ''
  for (let i = 0; i < hex.length; i += 2) {
    const code = parseInt(hex.substring(i, i + 2), 16)
    ascii += code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : '·'
  }
  return ascii
}

function formatHex(hex: string): string {
  const parts: string[] = []
  for (let i = 0; i < hex.length; i += 2) {
    parts.push(hex.substring(i, i + 2).toUpperCase())
  }
  return parts.join(' ')
}

export function HexViewer({ data, editable = false, onEdit, highlightSectorTrailer = true, readStatus }: Props) {
  const [editingCell, setEditingCell] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')

  const startEdit = useCallback((sector: number, block: number, value: string) => {
    if (!editable) return
    setEditingCell(`${sector}-${block}`)
    setEditValue(value)
  }, [editable])

  const commitEdit = useCallback((sector: number, block: number) => {
    if (onEdit && /^[0-9a-fA-F]{32}$/.test(editValue)) {
      onEdit(sector, block, editValue.toUpperCase())
    }
    setEditingCell(null)
  }, [editValue, onEdit])

  // 每个扇区的首块编号。之前用的是 render 期间自增的计数器，
  // React 并发渲染下可能被重跑，属于不纯的写法；这里改成纯计算。
  const blockBase: number[] = []
  let accBlock = 0
  for (const blocks of data) {
    blockBase.push(accBlock)
    accBlock += blocks.length
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
      <table className="w-full text-xs font-mono-tight">
        <thead>
          <tr className="bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            <th className="px-2 sm:px-3 py-2 text-left w-10 sm:w-12">Blk</th>
            <th className="px-2 sm:px-3 py-2 text-left w-12 sm:w-16">Sec</th>
            <th className="px-2 sm:px-3 py-2 text-left">Hex</th>
            <th className="px-3 py-2 text-left w-40 hidden sm:table-cell">ASCII</th>
          </tr>
        </thead>
        <tbody>
          {data.map((blocks, sector) =>
            blocks.map((hex, blockIdx) => {
              const blkNum = blockBase[sector] + blockIdx
              const isTrailer = highlightSectorTrailer && blockIdx === blocks.length - 1
              const cellKey = `${sector}-${blockIdx}`
              const status = readStatus?.[cellKey] ?? 'ok'

              const rowBg = isTrailer
                ? 'bg-[var(--accent-dim)]/10'
                : status === 'fail'
                ? 'bg-[var(--error)]/5'
                : sector % 2 === 0
                ? 'bg-[var(--bg-surface)]'
                : 'bg-[var(--bg-deep)]'

              const statusColor = status === 'ok'
                ? 'text-[var(--text)]'
                : status === 'fail'
                ? 'text-[var(--error)]/60'
                : 'text-[var(--text-muted)]'

              return (
                <tr
                  key={cellKey}
                  className={`${rowBg} border-t border-[var(--border)]/50 hover:bg-[var(--bg-elevated)] transition-colors`}
                >
                  <td className="px-2 sm:px-3 py-1 text-[var(--text-muted)]">{blkNum.toString().padStart(3, '0')}</td>
                  <td className="px-2 sm:px-3 py-1 text-[var(--text-muted)]">
                    {blockIdx === 0 && (
                      <span className="text-[var(--accent)] font-semibold">S{sector.toString().padStart(2, '0')}</span>
                    )}
                  </td>
                  <td className="px-2 sm:px-3 py-1">
                    {editingCell === cellKey ? (
                      <input
                        className="bg-[var(--bg-deep)] border border-[var(--primary)] rounded px-2 py-0.5 text-xs text-[var(--primary)] w-full font-mono outline-none"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onBlur={() => commitEdit(sector, blockIdx)}
                        onKeyDown={(e) => e.key === 'Enter' && commitEdit(sector, blockIdx)}
                        maxLength={32}
                        autoFocus
                      />
                    ) : (
                      <span
                        className={`${statusColor} ${editable ? 'cursor-pointer hover:text-[var(--primary)]' : ''} ${
                          isTrailer ? 'text-[var(--accent)]' : ''
                        }`}
                        onClick={() => startEdit(sector, blockIdx, hex)}
                      >
                        {formatHex(hex)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1 text-[var(--text-muted)] hidden sm:table-cell">{hexToAscii(hex)}</td>
                </tr>
              )
            })
          )}
        </tbody>
      </table>
    </div>
  )
}
