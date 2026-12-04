import { useState, useCallback, useRef, useEffect } from 'react'
import { Search, Upload, Download, Trash2, CreditCard, Edit3, Check, X, ChevronLeft } from 'lucide-react'
import { HexViewer } from '@/components/HexViewer'
import { wallet } from '@/lib/wallet/store'
import { TagType } from '@/lib/types'
import type { CardDump } from '@/lib/types'

const tagTypeLabels: Record<TagType, string> = {
  [TagType.UNKNOWN]: 'Unknown',
  [TagType.MF1_1K]: 'MF1K',
  [TagType.MF1_4K]: 'MF4K',
  [TagType.MF1_MINI]: 'Mini',
  [TagType.NTAG]: 'NTAG',
  [TagType.EM410X]: 'EM41',
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function WalletPage() {
  const [dumps, setDumps] = useState<CardDump[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [exportFormat, setExportFormat] = useState<'json' | 'bin' | 'eml'>('json')
  const fileRef = useRef<HTMLInputElement>(null)

  const loadDumps = useCallback(async () => {
    setLoading(true)
    try {
      const all = await wallet.getAll()
      setDumps(all)
    } catch {
      // db error
    } finally {
      setLoading(false)
    }
  }, [])

  // 首屏单独写一遍，不复用 loadDumps：它的第一句就是 setLoading(true)，在 effect 里
  // 同步调用会被判成级联渲染（而 loading 初值本来就是 true，那一下是多余的）。
  // 顺带加 alive 判断，避免卸载后 setState。
  useEffect(() => {
    let alive = true
    wallet
      .getAll()
      .then((all) => {
        if (alive) setDumps(all)
      })
      .catch(() => {
        // db error
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const filtered = dumps.filter(d =>
    d.name.toLowerCase().includes(search.toLowerCase()) ||
    d.uid.toLowerCase().includes(search.toLowerCase())
  )

  const selectedDump = dumps.find(d => d.id === selected)

  const handleDelete = useCallback(async (id: string) => {
    await wallet.delete(id)
    setDumps(prev => prev.filter(d => d.id !== id))
    if (selected === id) setSelected(null)
  }, [selected])

  const startRename = useCallback((d: CardDump) => {
    setRenaming(d.id)
    setRenameValue(d.name)
  }, [])

  const commitRename = useCallback(async () => {
    if (renaming && renameValue.trim()) {
      const dump = dumps.find(d => d.id === renaming)
      if (dump) {
        const updated = { ...dump, name: renameValue.trim() }
        await wallet.save(updated)
        setDumps(prev => prev.map(d =>
          d.id === renaming ? updated : d
        ))
      }
    }
    setRenaming(null)
  }, [renaming, renameValue, dumps])

  const handleImport = useCallback(() => {
    fileRef.current?.click()
  }, [])

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      await wallet.importDump(file)
      await loadDumps()
    } catch {
      // import error
    }
    if (fileRef.current) fileRef.current.value = ''
  }, [loadDumps])

  const handleExport = useCallback(async () => {
    if (!selectedDump) return
    try {
      const blob = await wallet.exportDump(selectedDump.id, exportFormat)
      const ext = exportFormat
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `${selectedDump.uid}_${selectedDump.name}.${ext}`
      a.click()
    } catch {
      // export error
    }
  }, [selectedDump, exportFormat])

  const listPanel = (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 mb-3">
        <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]">
          <Search size={14} className="text-[var(--text-muted)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索..."
            className="flex-1 bg-transparent text-sm outline-none text-[var(--text)] placeholder-[var(--text-muted)]"
          />
        </div>
        <button type="button"
          onClick={handleImport}
          className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] hover:border-[var(--primary)]/50 transition-colors"
          title="导入"
        >
          <Upload size={14} className="text-[var(--text-dim)]" />
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".bin,.json,.eml,.mct"
          className="hidden"
          onChange={handleFileChange}
        />
      </div>

      <div className="flex-1 overflow-y-auto space-y-1">
        {loading && (
          <div className="text-center py-12 text-[var(--text-muted)] text-sm">加载中...</div>
        )}
        {!loading && filtered.map(d => (
          <div
            key={d.id}
            onClick={() => setSelected(d.id)}
            className={`group flex items-center justify-between p-3 rounded-lg cursor-pointer transition-colors border ${
              selected === d.id
                ? 'bg-[var(--primary)]/10 border-[var(--primary)]/30'
                : 'bg-[var(--bg-surface)] border-transparent hover:bg-[var(--bg-elevated)]'
            }`}
          >
            <div className="min-w-0">
              {renaming === d.id ? (
                <div className="flex items-center gap-1">
                  <input
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    className="bg-[var(--bg-deep)] border border-[var(--primary)] rounded px-1.5 py-0.5 text-xs font-semibold outline-none w-28"
                    onKeyDown={(e) => { if (e.key === 'Enter') commitRename() }}
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                  />
                  <button type="button" onClick={(e) => { e.stopPropagation(); commitRename() }} className="text-[var(--success)]">
                    <Check size={12} />
                  </button>
                  <button type="button" onClick={(e) => { e.stopPropagation(); setRenaming(null) }} className="text-[var(--error)]">
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <div className="text-sm font-semibold truncate">{d.name}</div>
              )}
              <div className="flex items-center gap-2 mt-0.5">
                <span className="text-[13px] font-mono text-[var(--text-muted)]">{d.uid}</span>
                <span className="text-[13px] px-1 py-px rounded bg-[var(--accent)]/15 text-[var(--accent)]">
                  {tagTypeLabels[d.tagType]}
                </span>
              </div>
              <div className="text-[13px] text-[var(--text-muted)] mt-0.5">{formatDate(d.updatedAt)}</div>
            </div>
            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 sm:transition-opacity">
              <button type="button"
                onClick={(e) => { e.stopPropagation(); startRename(d) }}
                className="p-1 rounded hover:bg-[var(--bg-deep)]"
              >
                <Edit3 size={12} className="text-[var(--text-muted)]" />
              </button>
              <button type="button"
                onClick={(e) => { e.stopPropagation(); handleDelete(d.id) }}
                className="p-1 rounded hover:bg-[var(--error)]/10"
              >
                <Trash2 size={12} className="text-[var(--error)]/60" />
              </button>
            </div>
          </div>
        ))}
        {!loading && filtered.length === 0 && (
          <div className="text-center py-12 text-[var(--text-muted)] text-sm">暂无数据</div>
        )}
      </div>
    </div>
  )

  const detailPanel = selectedDump ? (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <button type="button"
            onClick={() => setSelected(null)}
            className="sm:hidden flex items-center gap-1 text-xs text-[var(--primary)] mb-2"
          >
            <ChevronLeft size={14} />
            返回
          </button>
          <div className="text-lg font-semibold truncate">{selectedDump.name}</div>
          <div className="text-xs text-[var(--text-muted)] font-mono mt-0.5">
            {selectedDump.uid} · {selectedDump.sectorCount} 扇区
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <select
            aria-label="导出格式"
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as 'json' | 'bin' | 'eml')}
            className="px-2 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-xs text-[var(--text)] outline-none"
          >
            <option value="json">JSON</option>
            <option value="bin">BIN</option>
            <option value="eml">EML</option>
          </select>
          <button type="button"
            onClick={() => { handleExport() }}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] hover:border-[var(--primary)]/50 text-sm text-[var(--text-dim)] transition-colors"
          >
            <Download size={14} />
            <span className="hidden sm:inline">导出</span>
          </button>
        </div>
      </div>
      <HexViewer data={selectedDump.data} editable />
    </div>
  ) : (
    <div className="flex flex-col items-center justify-center h-full text-[var(--text-muted)]">
      <CreditCard size={48} strokeWidth={1} />
      <span className="mt-4 text-sm">选择一个卡数据</span>
    </div>
  )

  return (
    <>
      {/* Desktop: side by side */}
      <div className="hidden sm:flex gap-6 h-[calc(100vh-7rem)]">
        <div className="w-80 flex-shrink-0">{listPanel}</div>
        <div className="flex-1 min-w-0 overflow-auto">{detailPanel}</div>
      </div>

      {/* Mobile: list/detail toggle */}
      <div className="sm:hidden h-[calc(100dvh-7.5rem)]">
        {selected && selectedDump ? (
          <div className="h-full overflow-auto">{detailPanel}</div>
        ) : (
          listPanel
        )}
      </div>
    </>
  )
}
