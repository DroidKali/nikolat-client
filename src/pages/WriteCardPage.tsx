import { useState, useCallback, useRef } from 'react'
import { Upload, CheckCircle, AlertCircle, Radio, FileUp } from 'lucide-react'
import { HexViewer } from '@/components/HexViewer'
import { useDevice } from '@/lib/hooks/useDevice'
import { wallet } from '@/lib/wallet/store'
import type { CardDump } from '@/lib/types'
import { bytes2hex } from '@/lib/hex'

type WriteChannel = 'normal' | 'gen1a' | 'gen2'
type DataSource = 'wallet' | 'manual' | 'file'
type WriteStatus = 'idle' | 'writing' | 'verifying' | 'done' | 'error'

export function WriteCardPage() {
  const { device, connected } = useDevice()
  const [channel, setChannel] = useState<WriteChannel>('normal')
  const [source, setSource] = useState<DataSource>('wallet')
  const [dumps, setDumps] = useState<CardDump[]>([])
  const [selectedDump, setSelectedDump] = useState<CardDump | null>(null)
  const [status, setStatus] = useState<WriteStatus>('idle')
  const [progress, setProgress] = useState(0)
  const [errorMsg, setErrorMsg] = useState('')
  const [manualHex, setManualHex] = useState('')
  const [lfMode, setLfMode] = useState(false)
  const [lfId, setLfId] = useState('')
  const [lfTarget, setLfTarget] = useState<'t5577' | '8265'>('t5577')
  const [fileBlocks, setFileBlocks] = useState<string[]>([])
  const [fileName, setFileName] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const loadDumps = useCallback(async () => {
    const all = await wallet.getAll()
    setDumps(all)
  }, [])

  useState(() => { loadDumps() })

  const handleFileImport = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setFileName(file.name)
    const reader = new FileReader()
    if (file.name.endsWith('.bin')) {
      reader.onload = () => {
        const buf = new Uint8Array(reader.result as ArrayBuffer)
        const blocks: string[] = []
        for (let i = 0; i < buf.length; i += 16) {
          blocks.push(bytes2hex(buf.slice(i, i + 16)))
        }
        setFileBlocks(blocks)
      }
      reader.readAsArrayBuffer(file)
    } else {
      reader.onload = () => {
        const text = reader.result as string
        const blocks = text.split('\n').map(l => l.trim()).filter(l => /^[0-9a-fA-F]{32}$/.test(l))
        setFileBlocks(blocks)
      }
      reader.readAsText(file)
    }
    e.target.value = ''
  }, [])

  const getBlocks = useCallback((): string[] => {
    if (source === 'wallet' && selectedDump) {
      return selectedDump.data.flat()
    }
    if (source === 'file' && fileBlocks.length > 0) {
      return fileBlocks
    }
    if (source === 'manual' && manualHex.trim()) {
      return manualHex.trim().split('\n').map(l => l.trim()).filter(l => /^[0-9a-fA-F]{32}$/.test(l))
    }
    return []
  }, [source, selectedDump, manualHex, fileBlocks])

  const handleWrite = useCallback(async () => {
    if (!device?.connected) return
    setStatus('writing')
    setProgress(0)
    setErrorMsg('')

    try {
      if (lfMode) {
        if (!/^[0-9a-fA-F]{10}$/.test(lfId)) throw new Error('LF ID 必须为 10 位十六进制')
        if (lfTarget === 't5577') {
          await device.writeT55xx(lfId)
        } else {
          await device.write82xx(lfId)
        }
        setStatus('done')
        return
      }

      const blocks = getBlocks()
      if (blocks.length === 0) throw new Error('无数据')

      if (channel === 'gen1a') {
        const unlocked = await device.unlockGen1a()
        if (!unlocked) throw new Error('Gen1A 解锁失败，非魔术卡？')
        for (let i = 0; i < blocks.length; i++) {
          setProgress(Math.round(((i + 1) / blocks.length) * 100))
          await device.gen1aWriteBlock(i, blocks[i])
        }
      } else if (channel === 'gen2') {
        const valid = await device.gdmTestValid()
        if (!valid) throw new Error('GDM 检测失败，非 CUID/Gen2 卡？')
        for (let i = 0; i < blocks.length; i++) {
          setProgress(Math.round(((i + 1) / blocks.length) * 100))
          await device.gdmWriteBlock(i, blocks[i])
        }
      } else {
        if (!selectedDump?.keys) throw new Error('普通写入需要密钥')
        const keys = selectedDump.keys
        let blockIdx = 0
        for (let s = 0; s < selectedDump.sectorCount; s++) {
          const sk = keys[s]
          const key = sk?.keyA ?? sk?.keyB
          if (!key) { blockIdx += (selectedDump.data[s]?.length ?? 4); continue }
          const sectorBlocks = selectedDump.data[s] ?? []
          for (let b = 0; b < sectorBlocks.length; b++) {
            if (b === sectorBlocks.length - 1) { blockIdx++; continue } // skip trailer
            setProgress(Math.round(((blockIdx + 1) / blocks.length) * 100))
            await device.writeBlock(blockIdx, sk.keyA ? 'A' : 'B', key, sectorBlocks[b])
            blockIdx++
          }
          blockIdx++ // trailer skipped
        }
      }

      setStatus('verifying')
      await new Promise(r => setTimeout(r, 500))
      setStatus('done')
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '写入失败')
      setStatus('error')
    }
  }, [device, channel, lfMode, lfId, lfTarget, getBlocks, selectedDump])

  const channels: { value: WriteChannel; label: string }[] = [
    { value: 'normal', label: '普通' },
    { value: 'gen1a', label: 'Gen1A' },
    { value: 'gen2', label: 'Gen2/CUID' },
  ]

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {!connected && (
        <div className="p-4 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-sm text-[var(--text-muted)] text-center">
          请先连接设备
        </div>
      )}

      {/* HF / LF toggle */}
      <div className="flex gap-2">
        <button
          onClick={() => setLfMode(false)}
          className={`px-4 py-2 rounded-lg text-sm transition-colors border ${
            !lfMode
              ? 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/30'
              : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border)]'
          }`}
        >
          HF 高频
        </button>
        <button
          onClick={() => setLfMode(true)}
          className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm transition-colors border ${
            lfMode
              ? 'bg-[var(--accent)]/10 text-[var(--accent)] border-[var(--accent)]/30'
              : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border)]'
          }`}
        >
          <Radio size={14} />
          LF 低频
        </button>
      </div>

      {lfMode ? (
        <div className="space-y-4">
          <div className="flex gap-2">
            {(['t5577', '8265'] as const).map(t => (
              <button
                key={t}
                onClick={() => setLfTarget(t)}
                className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                  lfTarget === t
                    ? 'bg-[var(--accent)]/10 text-[var(--accent)] border-[var(--accent)]/30'
                    : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border)]'
                }`}
              >
                {t === 't5577' ? 'T5577' : 'EM8265'}
              </button>
            ))}
          </div>
          <input
            value={lfId}
            onChange={(e) => setLfId(e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 10))}
            placeholder="EM4100 ID（10 位 hex，如 0102030405）"
            maxLength={10}
            className="w-full px-4 py-3 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-sm font-mono text-[var(--text)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]/50"
          />
        </div>
      ) : (
        <>
          {/* Write channel */}
          <div className="flex flex-wrap gap-2">
            {channels.map(c => (
              <button
                key={c.value}
                onClick={() => setChannel(c.value)}
                className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                  channel === c.value
                    ? 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/30'
                    : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border)]'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>

          {/* Data source */}
          <div className="flex flex-wrap gap-2">
            {([['wallet', '从卡包'], ['file', '导入文件'], ['manual', '手动输入']] as const).map(([v, l]) => (
              <button
                key={v}
                onClick={() => {
                  setSource(v as DataSource)
                  if (v === 'file') fileRef.current?.click()
                }}
                className={`px-4 py-2 rounded-lg text-sm transition-colors border ${
                  source === v
                    ? 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/30'
                    : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border)]'
                }`}
              >
                {l}
              </button>
            ))}
            <input
              ref={fileRef}
              type="file"
              accept=".bin,.eml,.mct,.txt"
              className="hidden"
              onChange={handleFileImport}
            />
          </div>

          {source === 'wallet' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto">
                {dumps.map(d => (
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
                {dumps.length === 0 && (
                  <div className="text-center py-8 text-sm text-[var(--text-muted)]">卡包为空</div>
                )}
              </div>
              {selectedDump && <HexViewer data={selectedDump.data} />}
            </div>
          )}

          {source === 'file' && (
            <div className="space-y-3">
              {fileBlocks.length > 0 ? (
                <div className="p-3 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <FileUp size={14} className="text-[var(--primary)]" />
                      <span className="text-sm font-mono">{fileName}</span>
                    </div>
                    <span className="text-xs text-[var(--text-muted)]">{fileBlocks.length} blocks</span>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => fileRef.current?.click()}
                  className="w-full py-8 rounded-lg border-2 border-dashed border-[var(--border)] text-sm text-[var(--text-muted)] hover:border-[var(--primary)]/30 transition-colors"
                >
                  选择 BIN 或 EML 文件
                </button>
              )}
            </div>
          )}

          {source === 'manual' && (
            <textarea
              value={manualHex}
              onChange={(e) => setManualHex(e.target.value)}
              placeholder="粘贴 hex 数据（每行一个 block，32 位十六进制）"
              className="w-full h-48 p-4 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-sm font-mono text-[var(--text)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--primary)]/50 resize-none"
            />
          )}
        </>
      )}

      {/* Write button + progress */}
      <div className="flex items-center gap-4">
        <button
          onClick={() => { handleWrite() }}
          disabled={!connected || status === 'writing' || status === 'verifying' || (!lfMode && getBlocks().length === 0 && !selectedDump) || (lfMode && lfId.length !== 10)}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--accent)]/30 hover:bg-[var(--accent)]/25 transition-colors text-sm disabled:opacity-40"
        >
          <Upload size={16} />
          写入
        </button>

        {(status === 'writing' || status === 'verifying') && !lfMode && (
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
              {status === 'writing' ? `写入中... ${progress}%` : '校验中...'}
            </span>
          </div>
        )}

        {status === 'writing' && lfMode && (
          <span className="text-xs text-[var(--text-muted)]">写入中...</span>
        )}

        {status === 'done' && (
          <div className="flex items-center gap-2 text-[var(--success)] text-sm">
            <CheckCircle size={16} />
            写入完成
          </div>
        )}

        {status === 'error' && (
          <div className="flex items-center gap-2 text-[var(--error)] text-sm">
            <AlertCircle size={16} />
            {errorMsg || '写入失败'}
          </div>
        )}
      </div>
    </div>
  )
}
