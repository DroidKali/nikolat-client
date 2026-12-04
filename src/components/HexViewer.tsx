import { useState, useCallback } from 'react'
import { InlineNotice } from './InlineNotice'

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

/** 只留十六进制字符并截到 32 位：手机输入法会插空格、句号、大写，直接滤掉 */
function cleanHex(value: string): string {
  return value.replace(/[^0-9a-fA-F]/g, '').slice(0, 32)
}

export function HexViewer({ data, editable = false, onEdit, highlightSectorTrailer = true, readStatus }: Props) {
  const [editingCell, setEditingCell] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  const startEdit = useCallback((sector: number, block: number, value: string) => {
    if (!editable) return
    setEditingCell(`${sector}-${block}`)
    setEditValue(value)
    setNotice(null)
  }, [editable])

  const cancelEdit = useCallback(() => {
    setEditingCell(null)
    setEditValue('')
  }, [])

  const commitEdit = useCallback((sector: number, block: number) => {
    if (!onEdit) {
      cancelEdit()
      return
    }
    if (!/^[0-9a-fA-F]{32}$/.test(editValue)) {
      // 原来这里直接把输入框关掉：用户以为改好了，其实什么都没写进去。
      // 现在明确说清楚，并保留原文不动。
      setNotice(
        `块 ${String(block).padStart(3, '0')} 没有保存：一块是 32 位十六进制，当前 ${editValue.length} 位。`,
      )
      cancelEdit()
      return
    }
    onEdit(sector, block, editValue.toUpperCase())
    setNotice(null)
    cancelEdit()
  }, [editValue, onEdit, cancelEdit])

  // 每个扇区的首块编号。之前用的是 render 期间自增的计数器，
  // React 并发渲染下可能被重跑，属于不纯的写法；这里改成纯计算。
  const blockBase: number[] = []
  let accBlock = 0
  for (const blocks of data) {
    blockBase.push(accBlock)
    accBlock += blocks.length
  }

  return (
    <>
      {notice && (
        <div className="mb-2">
          <InlineNotice tone="warn">{notice}</InlineNotice>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full table-fixed text-xs font-mono tnum">
          <colgroup>
            <col className="w-14" />
            <col className="w-14" />
            <col className="w-[21rem]" />
            <col />
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="bg-[var(--bg-elevated)] text-[var(--text-muted)]">
              <th scope="col" className="px-2 py-2 text-left font-medium">块</th>
              <th scope="col" className="px-2 py-2 text-left font-medium">扇区</th>
              <th scope="col" className="px-2 py-2 text-left font-medium">数据</th>
              <th scope="col" className="px-3 py-2 text-left font-medium">ASCII</th>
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
                    ? 'text-[var(--error)]'
                    : 'text-[var(--text-muted)]'

                return (
                  <tr
                    key={cellKey}
                    className={`${rowBg} border-t border-[var(--border)] hover:bg-[var(--bg-elevated)] transition-colors`}
                  >
                    <td className="px-2 py-1.5 text-[var(--text-muted)] tabular-nums">
                      {blkNum.toString().padStart(3, '0')}
                    </td>
                    <td className="px-2 py-1.5 text-[var(--text-muted)]">
                      {blockIdx === 0 && (
                        <span className="text-[var(--accent)] font-semibold">S{sector.toString().padStart(2, '0')}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {editingCell === cellKey ? (
                        <input
                          className="bg-[var(--bg-deep)] border border-[var(--primary)] rounded px-2 py-0.5 text-xs text-[var(--primary)] w-full min-w-0 font-mono outline-none"
                          value={editValue}
                          onChange={(e) => setEditValue(cleanHex(e.target.value))}
                          onBlur={() => commitEdit(sector, blockIdx)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              commitEdit(sector, blockIdx)
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelEdit()
                            }
                          }}
                          maxLength={32}
                          inputMode="text"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          aria-label={`块 ${blkNum} 的数据，32 位十六进制`}
                          autoFocus
                        />
                      ) : editable ? (
                        <button type="button"
                          onClick={() => startEdit(sector, blockIdx, hex)}
                          className={`${statusColor} ${isTrailer ? 'text-[var(--accent)]' : ''} block w-full text-left font-mono hover:text-[var(--primary)] transition-colors`}
                          aria-label={`编辑块 ${blkNum}`}
                        >
                          {formatHex(hex)}
                        </button>
                      ) : (
                        <span className={`${statusColor} ${isTrailer ? 'text-[var(--accent)]' : ''} font-mono`}>
                          {formatHex(hex)}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-[var(--text-muted)]">{hexToAscii(hex)}</td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </>
  )
}
