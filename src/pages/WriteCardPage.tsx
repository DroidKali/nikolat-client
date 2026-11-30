import { useState, useCallback } from 'react'
import { Upload, CheckCircle, AlertCircle } from 'lucide-react'
import { HexViewer } from '@/components/HexViewer'
import { mockDumps } from '@/lib/mock'
import type { CardDump } from '@/lib/types'

type WriteMode = 'dump' | 'manual'
type WriteStatus = 'idle' | 'writing' | 'verifying' | 'done' | 'error'

export function WriteCardPage() {
  const [mode, setMode] = useState<WriteMode>('dump')
  const [selectedDump, setSelectedDump] = useState<CardDump | null>(null)
  const [status, setStatus] = useState<WriteStatus>('idle')
  const [progress, setProgress] = useState(0)
  const [writeUid, setWriteUid] = useState(false)
  const [manualHex, setManualHex] = useState('')

  const handleWrite = useCallback(() => {
    setStatus('writing')
    setProgress(0)
    let p = 0
    const timer = setInterval(() => {
      p += 5
      setProgress(p)
      if (p >= 100) {
        clearInterval(timer)
        setStatus('verifying')
        setTimeout(() => setStatus('done'), 800)
      }
    }, 80)
  }, [])

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Mode toggle */}
      <div className="flex gap-2">
        {(['dump', 'manual'] as WriteMode[]).map(m => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className={`px-4 py-2 rounded-lg text-sm transition-colors border ${
              mode === m
                ? 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/30'
                : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text-dim)]'
            }`}
          >
            {m === 'dump' ? 'From Wallet' : 'Manual Hex'}
          </button>
        ))}
      </div>

      {mode === 'dump' && (
        <div className="space-y-3">
          {/* Dump selector */}
          <div className="grid grid-cols-1 gap-2">
            {mockDumps.map(d => (
              <button
                key={d.id}
                onClick={() => setSelectedDump(d)}
                className={`flex items-center justify-between p-3 rounded-lg border transition-colors text-left ${
                  selectedDump?.id === d.id
                    ? 'bg-[var(--primary)]/10 border-[var(--primary)]/30'
                    : 'bg-[var(--bg-surface)] border-[var(--border)] hover:border-[var(--primary)]/20'
                }`}
              >
                <div>
                  <div className="text-sm font-semibold">{d.name}</div>
                  <div className="text-xs text-[var(--text-muted)] mt-0.5 font-mono">{d.uid}</div>
                </div>
                <span className="text-xs text-[var(--text-muted)]">{d.sectorCount}S</span>
              </button>
            ))}
          </div>

          {selectedDump && <HexViewer data={selectedDump.data} />}
        </div>
      )}

      {mode === 'manual' && (
        <textarea
          value={manualHex}
          onChange={(e) => setManualHex(e.target.value)}
          placeholder="Paste hex data (32 hex chars per block, one per line)"
          className="w-full h-48 p-4 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-sm font-mono text-[var(--text)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--primary)]/50 resize-none"
        />
      )}

      {/* Options */}
      <div className="flex items-center gap-6">
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            checked={writeUid}
            onChange={(e) => setWriteUid(e.target.checked)}
            className="accent-[var(--primary)]"
          />
          <span className="text-[var(--text-dim)]">Write UID (Gen1A/CUID)</span>
        </label>
      </div>

      {/* Write button + status */}
      <div className="flex items-center gap-4">
        <button
          onClick={handleWrite}
          disabled={status === 'writing' || status === 'verifying' || (!selectedDump && !manualHex)}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--accent)]/30 hover:bg-[var(--accent)]/25 transition-colors text-sm disabled:opacity-40"
        >
          <Upload size={16} />
          Write
        </button>

        {(status === 'writing' || status === 'verifying') && (
          <div className="flex-1 space-y-1">
            <div className="h-1.5 bg-[var(--border)] rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-200"
                style={{
                  width: status === 'verifying' ? '100%' : `${progress}%`,
                  background: status === 'verifying' ? 'var(--warning)' : 'var(--accent)',
                }}
              />
            </div>
            <span className="text-xs text-[var(--text-muted)]">
              {status === 'writing' ? `Writing... ${progress}%` : 'Verifying...'}
            </span>
          </div>
        )}

        {status === 'done' && (
          <div className="flex items-center gap-2 text-[var(--success)] text-sm">
            <CheckCircle size={16} />
            Write complete
          </div>
        )}

        {status === 'error' && (
          <div className="flex items-center gap-2 text-[var(--error)] text-sm">
            <AlertCircle size={16} />
            Write failed
          </div>
        )}
      </div>
    </div>
  )
}
