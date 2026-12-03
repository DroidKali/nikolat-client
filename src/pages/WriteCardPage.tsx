import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { Upload, CheckCircle, AlertCircle, Radio, FileUp } from 'lucide-react'
import { HexViewer } from '@/components/HexViewer'
import { useDevice } from '@/lib/hooks/useDevice'
import type { NfcDevice } from '@/lib/ble/device'
import { wallet } from '@/lib/wallet/store'
import type { CardDump, KeyMap, KeyType } from '@/lib/types'
import { bytes2hex } from '@/lib/hex'
import { sectorToBlock, blocksInSector, blockToSector } from '@/lib/protocol/mifare'

type WriteChannel = 'normal' | 'gen1a' | 'gen2'
type DataSource = 'wallet' | 'manual' | 'file'
type WriteStatus = 'idle' | 'writing' | 'verifying' | 'done' | 'error'

/** 普通通道的一次写块操作 */
interface WriteOp {
  block: number
  /** 该扇区的两把钥匙，写的时候 KeyA 优先、失败自动换 KeyB */
  keyA: string | null
  keyB: string | null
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
  /** 普通通道是否顺带写 trailer（密钥 + 访问位）。默认关，写错会锁卡。 */
  const [writeTrailer, setWriteTrailer] = useState(false)
  /**
   * 写卡时的认证凭证：目标卡**当前**的密钥。
   *
   * 这是最容易搞混的一点：转储 trailer 里的 KeyA/KeyB 是「要写进去的内容」，
   * 不是「拿什么去认证」。新卡出厂密钥是 ffffffffffff，拿转储里的密钥去认证
   * 必然返回 0x6 MF_ERRAUTH。
   *
   * 留空则退回用转储里的密钥（适合目标卡和源卡密钥相同的情况）。
   */
  const [targetKey, setTargetKey] = useState('ffffffffffff')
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
   * 把「一维块列表」还原成按扇区分组的结构。
   *
   * 导入的 .bin / .eml / .mct 和手动粘贴都是一行一个块，没有扇区概念。
   * 但普通通道必须知道每块属于哪个扇区、用哪个密钥 —— 密钥就在该扇区的
   * trailer 里（第 6~11 字节 KeyA，16~21 字节 KeyB）。
   *
   * 之前普通通道干脆不接受这些来源，直接报「需要密钥」，等于把「文件里本来就
   * 带着密钥」这条路堵死了。
   */
  function blocksToDump(blocks: string[]): { data: string[][]; keys: KeyMap; sectorCount: number } | null {
    if (blocks.length === 0) return null
    // 与 wallet/store 的 importBin 一致：≤64 块按 1K 卡算，否则按 4K 的 40 个扇区
    const sectorCount = blocks.length <= 64 ? Math.floor(blocks.length / 4) : 40

    const data: string[][] = []
    const keys: KeyMap = {}
    let idx = 0

    for (let s = 0; s < sectorCount; s++) {
      const n = blocksInSector(s)
      const slice = blocks.slice(idx, idx + n)
      idx += n
      data[s] = slice
      if (slice.length === n) {
        const trailer = slice[n - 1]
        keys[s] = {
          keyA: trailer.substring(0, 12),
          keyB: trailer.substring(20, 32),
        }
      }
    }
    return { data, keys, sectorCount }
  }

  /** 真正要被写入的那份数据：卡包直接给，文件/手动现场还原 */
  const activeDump = useMemo(() => {
    if (source === 'wallet') return selectedDump
    return blocksToDump(getBlocks())
  }, [source, selectedDump, getBlocks])

  /** 全 0 密钥说明这份 dump 里没带密钥信息（常见于只读了数据块的转储） */
  const hasUsableKey = useCallback((k: string | null): k is string => {
    return !!k && k !== '000000000000'
  }, [])

  /**
   * 普通通道的写入计划，拆成「数据块」和「trailer」两批。
   *
   * 块号用 sectorToBlock(s) + b 绝对计算，不靠累加 —— 原来那版是 `blockIdx++`
   * 一路加下去，而且 trailer 在内层 `blockIdx++` 之后外层又 `blockIdx++` 一次，
   * 每个扇区多跳一块，从第二个扇区起全部写到错误位置。
   *
   * trailer 单独放一批、最后统一写：它里面是 KeyA/KeyB 和访问位，写完这个扇区的
   * 密钥就变了，所以必须等该扇区的数据块都落盘之后再动它。
   */
  const buildPlan = useCallback((): { blocks: WriteOp[]; trailers: WriteOp[] } => {
    const dump = activeDump
    const blocks: WriteOp[] = []
    const trailers: WriteOp[] = []
    if (!dump?.keys) return { blocks, trailers }

    for (let s = 0; s < dump.sectorCount; s++) {
      const sk = dump.keys[s]
      if (!sk) continue
      if (!hasUsableKey(sk.keyA) && !hasUsableKey(sk.keyB)) continue

      const base = sectorToBlock(s)
      const trailerIdx = blocksInSector(s) - 1
      const sectorBlocks = dump.data[s] ?? []

      for (let b = 0; b < sectorBlocks.length; b++) {
        // 0 扇区第 0 块是厂商块（UID / BCC / SAK / ATQA）。普通 M1 卡这一块
        // 根本不可写，硬写会让整个流程在第一步就失败。改 UID 是 Gen2 / GDM 的事。
        if (s === 0 && b === 0) continue
        if (!sectorBlocks[b]) continue
        const op: WriteOp = {
          block: base + b,
          keyA: hasUsableKey(sk.keyA) ? sk.keyA : null,
          keyB: hasUsableKey(sk.keyB) ? sk.keyB : null,
          data: sectorBlocks[b],
        }
        if (b === trailerIdx) trailers.push(op)
        else blocks.push(op)
      }
    }
    return { blocks, trailers }
  }, [activeDump, hasUsableKey])

  const { blocks: writePlan, trailers: trailerPlan } = useMemo(() => buildPlan(), [buildPlan])

  /** 有密钥、真的会写的扇区数 —— 用来提示有多少扇区被跳过 */
  const coveredSectors = useMemo(
    () => new Set(writePlan.map((op) => blockToSector(op.block))).size,
    [writePlan],
  )

  const totalWrites = writePlan.length + (writeTrailer ? trailerPlan.length : 0)

  /**
   * 写一个块。候选密钥按顺序试，去重后逐个 attempt：
   *   1. 用户指定的目标卡密钥（默认全 F，也就是新卡的出厂密钥）
   *   2. 转储该扇区 trailer 里的 KeyA
   *   3. 转储该扇区 trailer 里的 KeyB
   *
   * 第 1 项是必须的：拿转储里的密钥去认证一张新卡，结果永远是 0x6 MF_ERRAUTH。
   */
  async function writeOne(
    dev: NfcDevice,
    op: WriteOp,
    userKey: string | null,
  ): Promise<{ keyType: KeyType; key: string }> {
    const raw: { keyType: KeyType; key: string }[] = []
    if (userKey) raw.push({ keyType: 'A', key: userKey })
    if (op.keyA) raw.push({ keyType: 'A', key: op.keyA })
    if (op.keyB) raw.push({ keyType: 'B', key: op.keyB })

    // 同一个密钥不重复试：KeyA 和 KeyB 相同的时候试两次纯属浪费一次 BLE 往返
    const seen = new Set<string>()
    const candidates = raw.filter((c) => {
      if (seen.has(c.key)) return false
      seen.add(c.key)
      return true
    })

    let lastErr: unknown
    for (const c of candidates) {
      try {
        await dev.writeBlock(op.block, c.keyType, c.key, op.data)
        return c
      } catch (e) {
        lastErr = e
      }
    }
    const why = lastErr instanceof Error ? `：${lastErr.message}` : ''
    throw new Error(`block ${op.block} 写入失败（试过 ${candidates.length} 把钥匙）${why}`)
  }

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

      // 普通通道：用每个扇区 trailer 里的 KeyA / KeyB 认证后写数据块。
      // 卡包的 keys 来自读取过程，导入文件/手动粘贴的 keys 从 trailer 里解析，
      // 两条路都走这里。
      if (writePlan.length === 0) {
        const sectors = activeDump?.sectorCount ?? 0
        throw new Error(
          sectors === 0
            ? '没有数据：先从卡包选一张卡，或导入 / 粘贴一份转储'
            : '这份转储里没有可用密钥：每个扇区 trailer 的 KeyA / KeyB 都是空或全 0。'
              + '换一份完整读出的转储，或改用 Gen1A / Gen2 通道（不需要密钥）',
        )
      }

      const dev = device

      // 认证凭证：目标卡当前的密钥。留空则用转储里的。
      const tk = targetKey.trim().toLowerCase()
      if (tk && !/^[0-9a-f]{12}$/.test(tk)) {
        throw new Error('目标卡密钥必须是 12 位十六进制（例如 ffffffffffff），或者留空')
      }
      const userKey = tk || null

      const used: { keyType: KeyType; key: string }[] = []

      // 第一批：数据块
      for (let i = 0; i < writePlan.length; i++) {
        used.push(await writeOne(dev, writePlan[i], userKey))
        setProgress(Math.round(((i + 1) / writePlan.length) * 70))
      }

      // 校验数据块 —— 必须排在写 trailer 之前。
      // trailer 一写，这个扇区的 KeyA/KeyB 就变成新值，拿写入时的旧 key 去读会被拒，
      // 校验会全部误报失败。原来这里是 sleep(500) 假装验证，现在是真的读回来比。
      setStatus('verifying')
      let bad = 0
      for (let i = 0; i < writePlan.length; i++) {
        const op = writePlan[i]
        try {
          const back = await device.readBlock(op.block, used[i].keyType, used[i].key)
          if (back.toLowerCase() !== op.data.toLowerCase()) bad++
        } catch {
          bad++
        }
        setProgress(70 + Math.round(((i + 1) / writePlan.length) * 25))
      }
      if (bad > 0) {
        throw new Error(`写入后校验失败：${bad}/${writePlan.length} 块读回来和写入值不一致`)
      }

      // 第三批：trailer。放在最后、且不做读回校验 —— 写完之后密钥是新值，
      // 用新 key 读又可能被访问位禁止（这是合法的），两种情况都会误报。
      if (writeTrailer && trailerPlan.length > 0) {
        setStatus('writing')
        for (let i = 0; i < trailerPlan.length; i++) {
          await writeOne(dev, trailerPlan[i], userKey)
          setProgress(95 + Math.round(((i + 1) / trailerPlan.length) * 5))
        }
      }

      setStatus('done')
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '写入失败')
      setStatus('error')
    }
  }, [device, channel, lfMode, lfId, lfTarget, writePlan, trailerPlan, writeTrailer, targetKey, rawOps, source, selectedDump, activeDump])

  // 能不能写，按通道分开判断。原来是 `getBlocks().length === 0 && !selectedDump`，
  // 用 and 连起来意味着「有选中的 dump 但数据是空的」时按钮仍然可点，
  // 点下去才报「无数据」。
  const canWrite = lfMode
    ? lfId.length === 10
    : channel === 'normal'
      ? writePlan.length > 0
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
            <div className="space-y-2">
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                普通通道用下面这串「目标卡密钥」认证后写数据块 —— 转储 trailer 里的 KeyA / KeyB
                是要写进去的<b>内容</b>，不是认证凭证。当前覆盖 <b>{coveredSectors}</b> 个扇区、
                <b>{totalWrites}</b> 块，写完会逐块读回校验。
                {activeDump && coveredSectors < activeDump.sectorCount && (
                  <span className="text-[var(--warning)]">
                    {' '}另有 {activeDump.sectorCount - coveredSectors} 个扇区没有可用密钥，会被跳过。
                  </span>
                )}
                <br />
                0 扇区第 0 块（UID）不写，改 UID 请用 Gen2 / GDM 通道。
              </p>

              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-[var(--text-muted)]">目标卡密钥</span>
                <input
                  value={targetKey}
                  onChange={(e) => setTargetKey(e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 12))}
                  placeholder="ffffffffffff"
                  maxLength={12}
                  spellCheck={false}
                  className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border)] text-xs font-mono w-32 text-[var(--text)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--primary)]/50"
                />
                <span className="text-xs text-[var(--text-muted)]">
                  认证<b>目标卡</b>用这个，新卡一般是全 F。留空则退回用转储里的密钥。
                </span>
              </div>

              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={writeTrailer}
                  onChange={(e) => setWriteTrailer(e.target.checked)}
                  className="mt-0.5 accent-[var(--warning)]"
                />
                <span className="text-xs leading-relaxed text-[var(--text-muted)]">
                  同时写入 trailer（KeyA / KeyB / 访问位），{trailerPlan.length} 块
                  <span className="text-[var(--warning)]">
                    {' '}—— 访问位写错会让卡片永久锁死，这部分不做读回校验。
                  </span>
                  <br />
                  不开这个开关，新卡的密钥仍是出厂默认，不能直接替代原卡。
                </span>
              </label>
            </div>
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
