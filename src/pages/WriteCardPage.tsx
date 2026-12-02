import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { Upload, CheckCircle, AlertCircle, Radio, FileUp } from 'lucide-react'
import { HexViewer } from '@/components/HexViewer'
import { useDevice } from '@/lib/hooks/useDevice'
import { wallet } from '@/lib/wallet/store'
import type { CardDump, KeyType } from '@/lib/types'
import { bytes2hex } from '@/lib/hex'
import { sectorToBlock, blocksInSector } from '@/lib/protocol/mifare'

type WriteChannel = 'normal' | 'gen1a' | 'gen2'
type DataSource = 'wallet' | 'manual' | 'file'
type WriteStatus = 'idle' | 'writing' | 'verifying' | 'done' | 'error'

/** 普通通道的一次写块操作 */
interface WriteOp {
  block: number
  keyType: KeyType
  key: string
  data: string
}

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

  // 之前这里是 `useState(() => { loadDumps() })` —— useState 的初始化函数是给
  // 初始值用的，不是生命周期钩子。它会在 render 期间跑副作用（setDumps），
  // StrictMode 下还执行两次，而且返回值直接被丢弃。
  // 现在直接写在 effect 里，带 alive 守卫，避免卸载后 setState。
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
    return () => {
      alive = false
    }
  }, [])

  const handleFileImport = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setFileName(file.name)
    // 先清空：换文件后如果新文件解析失败，旧数据还留着就会被当成新数据写进去
    setFileBlocks([])
    setErrorMsg('')
    setStatus('idle')

    const reader = new FileReader()
    if (file.name.endsWith('.bin')) {
      reader.onload = () => {
        const buf = new Uint8Array(reader.result as ArrayBuffer)
        if (buf.length === 0 || buf.length % 16 !== 0) {
          setErrorMsg(`文件 ${buf.length} 字节，不是 16 的整数倍，不像标准 M1 转储`)
          setStatus('error')
          return
        }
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
        if (blocks.length === 0) {
          setErrorMsg('文件里没有找到 32 位十六进制的块（.eml / .mct 每块一行）')
          setStatus('error')
          return
        }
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

  /**
   * 普通通道的写入计划。
   *
   * 块号用 sectorToBlock(s) + b 绝对计算，不靠累加 —— 原来那版是 `blockIdx++`
   * 一路加下去，而且 trailer 在内层 `blockIdx++` 之后外层又 `blockIdx++` 一次，
   * 每个扇区多跳一块，从第二个扇区起全部写到错误位置。
   *
   * trailer（扇区最后一块）一律跳过：里面是 KeyA/KeyB 和访问位，写错一次卡就废。
   */
  const buildPlan = useCallback((): WriteOp[] => {
    const dump = selectedDump
    if (!dump?.keys) return []

    const ops: WriteOp[] = []
    for (let s = 0; s < dump.sectorCount; s++) {
      const sk = dump.keys[s]
      if (!sk) continue
      const keyType: KeyType = sk.keyA ? 'A' : 'B'
      const key = sk.keyA ?? sk.keyB
      if (!key) continue

      const base = sectorToBlock(s)
      const trailerIdx = blocksInSector(s) - 1
      const blocks = dump.data[s] ?? []

      for (let b = 0; b < blocks.length; b++) {
        if (b === trailerIdx) continue
        if (!blocks[b]) continue
        ops.push({ block: base + b, keyType, key, data: blocks[b] })
      }
    }
    return ops
  }, [selectedDump])

  const plan = useMemo(() => buildPlan(), [buildPlan])

  /**
   * Gen1A / Gen2 的整卡写入列表（含 trailer）。
   *
   * 卡包数据按扇区存，必须用 sectorToBlock 展开 —— 如果直接 `data.flat()` 再
   * 按数组下标当块号，只要中间有扇区没读出来，后面所有块都会整体前移，写到
   * 错误的位置。文件/手动输入本身就是连续的，按下标走没问题。
   */
  const buildRawOps = useCallback((): { block: number; data: string }[] => {
    if (source === 'wallet' && selectedDump) {
      const ops: { block: number; data: string }[] = []
      for (let s = 0; s < selectedDump.sectorCount; s++) {
        const base = sectorToBlock(s)
        const blocks = selectedDump.data[s] ?? []
        for (let b = 0; b < blocks.length; b++) {
          if (!blocks[b]) continue
          ops.push({ block: base + b, data: blocks[b] })
        }
      }
      return ops
    }
    return getBlocks().map((data, i) => ({ block: i, data }))
  }, [source, selectedDump, getBlocks])

  const rawOps = useMemo(() => buildRawOps(), [buildRawOps])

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

      if (channel === 'gen1a' || channel === 'gen2') {
        // Gen1A / Gen2 是整卡克隆，包含 trailer —— 那是复制原卡密钥所必需的，
        // 数据来自原卡 dump，访问位和密钥本来就是配套的。
        if (rawOps.length === 0) throw new Error('无数据')

        const maxBlocks = 256   // 4K 卡上限
        const overflow = rawOps.find((op) => op.block >= maxBlocks)
        if (overflow) {
          throw new Error(`数据块号 ${overflow.block} 超过 4K 卡容量（最大 ${maxBlocks - 1}）`)
        }
        // 卡包缺扇区时能写但不完整，说出来，别让用户以为克隆成功了
        if (source === 'wallet' && selectedDump) {
          const expected = selectedDump.data.reduce((n, blocks) => n + blocks.length, 0)
          if (rawOps.length < expected) {
            throw new Error(`数据不完整：期望 ${expected} 块，实际 ${rawOps.length} 块（有扇区没读出来，整卡克隆会缺数据）`)
          }
        }

        if (channel === 'gen1a') {
          const unlocked = await device.unlockGen1a()
          if (!unlocked) throw new Error('Gen1A 解锁失败，非魔术卡？')
          for (let i = 0; i < rawOps.length; i++) {
            setProgress(Math.round(((i + 1) / rawOps.length) * 100))
            await device.gen1aWriteBlock(rawOps[i].block, rawOps[i].data)
          }
        } else {
          const valid = await device.gdmTestValid()
          if (!valid) throw new Error('GDM 检测失败，非 CUID/Gen2 卡？')
          for (let i = 0; i < rawOps.length; i++) {
            setProgress(Math.round(((i + 1) / rawOps.length) * 100))
            await device.gdmWriteBlock(rawOps[i].block, rawOps[i].data)
          }
        }
        setStatus('done')
        return
      }

      // 普通通道：必须有这一扇区的密钥，所以只能基于卡包里读出来的 dump。
      // 选「导入文件 / 手动输入」时没有密钥，写不了。
      if (source !== 'wallet') {
        throw new Error('普通写入需要扇区密钥：请从「卡包」选一张已读出的卡；导入文件或手动输入请用 Gen1A / Gen2 通道')
      }
      if (plan.length === 0) {
        throw new Error('没有可写的数据：检查这张卡是否读到了扇区密钥')
      }

      for (let i = 0; i < plan.length; i++) {
        const op = plan[i]
        await device.writeBlock(op.block, op.keyType, op.key, op.data)
        setProgress(Math.round(((i + 1) / plan.length) * 90))
      }

      // 真校验：逐块读回来比。
      // 原来这里是 `setStatus('verifying')` 然后 sleep(500) 就宣布完成 —— 什么也没验，
      // 只是让 UI 看起来负责。写卡不校验，等于把「写没写进去」交给运气。
      setStatus('verifying')
      let bad = 0
      for (let i = 0; i < plan.length; i++) {
        const op = plan[i]
        try {
          const back = await device.readBlock(op.block, op.keyType, op.key)
          if (back.toLowerCase() !== op.data.toLowerCase()) bad++
        } catch {
          bad++
        }
        setProgress(90 + Math.round(((i + 1) / plan.length) * 10))
      }
      if (bad > 0) {
        throw new Error(`写入后校验失败：${bad}/${plan.length} 块读回来和写入值不一致`)
      }

      setStatus('done')
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '写入失败')
      setStatus('error')
    }
  }, [device, channel, lfMode, lfId, lfTarget, plan, rawOps, source, selectedDump])

  // 能不能写，按通道分开判断。原来是 `getBlocks().length === 0 && !selectedDump`，
  // 用 and 连起来意味着「有选中的 dump 但数据是空的」时按钮仍然可点，
  // 点下去才报「无数据」。
  const canWrite = lfMode
    ? lfId.length === 10
    : channel === 'normal'
      ? plan.length > 0
      : rawOps.length > 0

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

          {channel === 'normal' && (
            <p className="text-xs leading-relaxed text-[var(--text-muted)]">
              普通通道只写数据块，跳过每个扇区最后一块（trailer，里面是 Key 和访问位，
              写错一次卡就废）。当前可写 <b>{plan.length}</b> 块，写完会逐块读回校验。
              要整卡克隆（含密钥）请用 Gen1A / Gen2。
            </p>
          )}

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
          disabled={!connected || status === 'writing' || status === 'verifying' || !canWrite}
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
                  width: `${progress}%`,
                  background: status === 'verifying' ? 'var(--warning)' : 'var(--accent)',
                }}
              />
            </div>
            <span className="text-xs text-[var(--text-muted)]">
              {status === 'writing' ? `写入中... ${progress}%` : `读回校验中... ${progress}%`}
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
