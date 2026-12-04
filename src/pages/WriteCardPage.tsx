import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { Upload, CheckCircle, AlertCircle, Radio, FileUp } from 'lucide-react'
import { HexViewer } from '@/components/HexViewer'
import { InlineNotice } from '@/components/InlineNotice'
import { useDevice } from '@/lib/hooks/useDevice'
import type { NfcDevice } from '@/lib/ble/device'
import { wallet } from '@/lib/wallet/store'
import type { CardDump, KeyMap, KeyType } from '@/lib/types'
import { bytes2hex } from '@/lib/hex'
import {
  sectorToBlock, blocksInSector,
  isBlankTrailer, sanitizeTrailerAccess, strictReadOnlyBlocks,
} from '@/lib/protocol/mifare'

type WriteChannel = 'normal' | 'gen1a' | 'gen2'
type DataSource = 'wallet' | 'manual' | 'file'
type WriteStatus = 'idle' | 'writing' | 'verifying' | 'done' | 'error'

/**
 * 普通通道的写入单元：一个扇区一批。
 * 用 0x47 一次写整个扇区，而不是 0x46 一块一块写 —— 64 块从 64 次往返降到 16 次。
 */
interface SectorJob {
  sector: number
  /** 该扇区的两把钥匙，写的时候按 targetKey → KeyA → KeyB 顺序试 */
  keyA: string | null
  keyB: string | null
  /** 扇区内块索引（0..15），与 datas 一一对应 */
  idxs: number[]
  datas: string[]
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
  const [confirmOpen, setConfirmOpen] = useState(false)
  const confirmRef = useRef<HTMLDialogElement>(null)

  // 原生 <dialog> 的开关由 showModal/close 控制，React 只负责同步状态
  useEffect(() => {
    const dlg = confirmRef.current
    if (!dlg) return
    if (confirmOpen && !dlg.open) dlg.showModal()
    else if (!confirmOpen && dlg.open) dlg.close()
  }, [confirmOpen])
  const [fileName, setFileName] = useState('')
  /**
   * 是否同时写 trailer（密钥 + 访问位）。
   *
   * 默认开 —— 和原小程序一致，它本来就是个完整克隆工具：不写 trailer，新卡的
   * 密钥还是出厂默认，没法替代原卡。风险是访问位写错会永久锁卡，所以显式列出来。
   */
  const [writeTrailer, setWriteTrailer] = useState(true)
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
  const buildJobs = useCallback((): SectorJob[] => {
    const dump = activeDump
    if (!dump?.keys) return []

    const jobs: SectorJob[] = []
    for (let s = 0; s < dump.sectorCount; s++) {
      const sk = dump.keys[s]
      if (!sk) continue
      if (!hasUsableKey(sk.keyA) && !hasUsableKey(sk.keyB)) continue

      const blocks = dump.data[s] ?? []
      const trailerIdx = blocksInSector(s) - 1
      const idxs: number[] = []
      const datas: string[] = []

      for (let b = 0; b < blocks.length; b++) {
        // 0 扇区第 0 块是厂商块（UID / BCC / SAK / ATQA），普通卡写不了。
        // 原小程序会最后单独试一次、失败也算正常；这里直接不碰，避免整个流程被打断。
        if (s === 0 && b === 0) continue
        const isTrailer = b === trailerIdx
        if (isTrailer && !writeTrailer) continue
        if (!blocks[b]) continue
        // 全 0 的 trailer = 这个扇区没读出来。写下去会得到 KeyA/KeyB 全 0 且访问位
        // 全 0，扇区当场锁死 —— 宁可少写一块，也不能把目的卡写废。
        if (isTrailer && isBlankTrailer(blocks[b])) continue
        idxs.push(b)
        // 访问位非法（含全 0）时换成出厂默认，对应 PM3 `hf mf restore` 的处理
        datas.push(isTrailer ? sanitizeTrailerAccess(blocks[b]).hex : blocks[b])
      }

      if (idxs.length === 0) continue
      jobs.push({ sector: s, keyA: sk.keyA, keyB: sk.keyB, idxs, datas })
    }
    return jobs
  }, [activeDump, hasUsableKey, writeTrailer])

  const jobs = useMemo(() => buildJobs(), [buildJobs])

  /** 会实际写入的扇区数 / 块数 */
  const coveredSectors = jobs.length
  const totalWrites = jobs.reduce((n, j) => n + j.idxs.length, 0)
  /** 其中有多少是 trailer 块（用于提示文案） */
  const trailerBlocks = useMemo(
    () => jobs.reduce((n, j) => n + (j.idxs.includes(blocksInSector(j.sector) - 1) ? 1 : 0), 0),
    [jobs],
  )

  /**
   * 写一个块。候选密钥按顺序试，去重后逐个 attempt：
   *   1. 用户指定的目标卡密钥（默认全 F，也就是新卡的出厂密钥）
   *   2. 转储该扇区 trailer 里的 KeyA
   *   3. 转储该扇区 trailer 里的 KeyB
   *
   * 第 1 项是必须的：拿转储里的密钥去认证一张新卡，结果永远是 0x6 MF_ERRAUTH。
   */
  /**
   * 写一个扇区。返回写失败的**绝对块号**列表（空 = 全部成功）。
   *
   * 和原小程序同一个套路：先用一把钥匙整批写，把失败的块挑出来，换下一把钥匙
   * 只重写那几块；整批被拒（0x6 MF_ERRAUTH）则换钥匙重试全部。
   *
   * 失败不中断 —— 一个扇区写不进去就继续写下一个，最后统一报告。原来遇到第一
   * 个失败就抛错，等于「第 3 块坏了，剩下 60 块全不写」。
   */
  async function writeSectorJob(
    dev: NfcDevice,
    job: SectorJob,
    userKey: string | null,
  ): Promise<number[]> {
    const raw: { keyType: KeyType; key: string }[] = []
    if (userKey) raw.push({ keyType: 'A', key: userKey })
    if (job.keyA) raw.push({ keyType: 'A', key: job.keyA })
    if (job.keyB) raw.push({ keyType: 'B', key: job.keyB })

    // 同一把钥匙不重复试（KeyA 和 KeyB 相同时试两次纯属浪费往返）
    const seen = new Set<string>()
    const candidates = raw.filter((c) => {
      if (seen.has(c.key)) return false
      seen.add(c.key)
      return true
    })

    let pending = job.idxs.map((idx, n) => ({ idx, data: job.datas[n] }))
    let sawError = false

    for (const c of candidates) {
      if (pending.length === 0) break
      try {
        const bits = await dev.writeSector(
          job.sector, c.keyType, c.key,
          pending.map((p) => p.idx),
          pending.map((p) => p.data),
        )
        pending = pending.filter((p) => !bits[p.idx])
      } catch {
        // 整批被拒，换下一把钥匙重试剩余全部
        sawError = true
      }
    }

    void sawError
    const base = sectorToBlock(job.sector)
    return pending.map((p) => base + p.idx)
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
        const trailerIdx = blocksInSector(s) - 1
        for (let b = 0; b < blocks.length; b++) {
          if (!blocks[b]) continue
          const isTrailer = b === trailerIdx
          // 整卡克隆同样要躲开「没读出来的 trailer」：魔术卡写了全 0 trailer
          // 一样会把扇区锁死（后门能读写数据块，但访问位已经是死值）
          if (isTrailer && isBlankTrailer(blocks[b])) continue
          ops.push({
            block: base + b,
            data: isTrailer ? sanitizeTrailerAccess(blocks[b]).hex : blocks[b],
          })
        }
      }
      return ops
    }
    return getBlocks().map((data, i) => ({ block: i, data }))
  }, [source, selectedDump, getBlocks])

  const rawOps = useMemo(() => buildRawOps(), [buildRawOps])

  /**
   * 写之前的 trailer 体检：哪些扇区的访问位非法、哪些整块没读出来、哪些会被写成只读。
   *
   * 这几件事以前都是「写到一半才发现」——非法访问位会让扇区当场锁死，
   * 全 0 trailer 会把 KeyA/KeyB 一起写成 0，等于把目的卡废掉半个扇区。
   * 现在先算清楚，写之前就说出来。
   */
  const trailerAudit = useMemo(() => {
    const zero: number[] = []
    const fixed: number[] = []
    const readOnly: number[] = []
    const dump = activeDump
    if (!dump) return { zero, fixed, readOnly }
    for (let s = 0; s < dump.sectorCount; s++) {
      const blocks = dump.data[s] ?? []
      const trailer = blocks[blocksInSector(s) - 1]
      if (!trailer) continue
      if (isBlankTrailer(trailer)) {
        zero.push(s)
        continue
      }
      if (trailer.length < 20) continue
      const acHex = trailer.slice(12, 20)
      const ac = new Uint8Array(3)
      for (let i = 0; i < 3; i++) ac[i] = parseInt(acHex.slice(i * 2, i * 2 + 2), 16)
      if (sanitizeTrailerAccess(trailer).replaced) fixed.push(s)
      if (strictReadOnlyBlocks(ac).length > 0) readOnly.push(s)
    }
    return { zero, fixed, readOnly }
  }, [activeDump])

  const handleWrite = useCallback(async () => {
    if (!device?.connected) return
    setStatus('writing')
    setProgress(0)
    setErrorMsg('')

    // 收尾时统一展示的提示（不阻断写入，只是别让用户以为一切正常）
    const notes: string[] = []
    const sectorsText = (list: number[]) =>
      list.slice(0, 6).map((n) => `S${n.toString().padStart(2, '0')}`).join('/')
      + (list.length > 6 ? `…（共 ${list.length} 个）` : '')

    if (trailerAudit.zero.length) {
      notes.push(`${sectorsText(trailerAudit.zero)} 的 trailer 全 0（没读出来），已跳过不写`)
    }
    if (trailerAudit.fixed.length) {
      notes.push(`${sectorsText(trailerAudit.fixed)} 的访问位非法，已替换为出厂值 ${'FF078069'}`)
    }
    if (trailerAudit.readOnly.length) {
      notes.push(`${sectorsText(trailerAudit.readOnly)} 写完后为只读（仅 Gen1a 魔术卡能再改）`)
    }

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
          // 0x51 批量写（一次 16 块），响应带 2 字节位图 —— 逐块 0x50 要 N 次往返，
          // 而且拿不到"哪一块没写进去"的逐块结果。
          // 必须按「连续块号」切批：dump 里可能缺块，整段平铺会把后面的数据写错位。
          setProgress(10)
          const failed: number[] = []
          for (let i = 0; i < rawOps.length;) {
            let j = i + 1
            while (
              j < rawOps.length &&
              j - i < 16 &&
              rawOps[j].block === rawOps[j - 1].block + 1
            ) j++
            const batch = rawOps.slice(i, j)
            const bad = await device.gen1aWriteAll(batch[0].block, batch.map(o => o.data))
            failed.push(...bad)
            setProgress(10 + Math.round((j / rawOps.length) * 90))
            i = j
          }
          setProgress(100)
          if (failed.length > 0) {
            throw new Error(`Gen1A 写入有 ${failed.length} 块失败：${failed.slice(0, 8).join(', ')}`)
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
      if (jobs.length === 0) {
        const sectors = activeDump?.sectorCount ?? 0
        throw new Error(
          sectors === 0
            ? '没有数据：先从卡包选一张卡，或导入 / 粘贴一份转储'
            : '这份转储里没有可用密钥：每个扇区 trailer 的 KeyA / KeyB 都是空或全 0。'
              + '换一份完整读出的转储，或改用 Gen1A / Gen2 通道（不需要密钥）',
        )
      }

      const dev = device

      // 认证凭证：目标卡当前的密钥。留空则退回用转储里的。
      const tk = targetKey.trim().toLowerCase()
      if (tk && !/^[0-9a-f]{12}$/.test(tk)) {
        throw new Error('目标卡密钥必须是 12 位十六进制（例如 ffffffffffff），或者留空')
      }
      const userKey = tk || null

      // 逐扇区批量写（0x47，一次一个扇区），失败不中断，全部写完再统一报告
      const failedBlocks: number[] = []
      for (let i = 0; i < jobs.length; i++) {
        const bad = await writeSectorJob(dev, jobs[i], userKey)
        failedBlocks.push(...bad)
        setProgress(Math.round(((i + 1) / jobs.length) * 70))
      }

      // 读回校验。
      //
      // 写了 trailer 的扇区要用「刚写进去的新 KeyA」去读，不能用旧 key ——
      // 那个扇区的密钥已经换成 trailer 里的值了。读成功本身就证明 trailer 写对了；
      // 读不进去（访问位禁止 / 新密钥不可读）就跳过，不当成失败，因为在这一层
      // 分不清「写失败」和「读禁止」。
      setStatus('verifying')
      let mismatch = 0
      let checked = 0
      let skipped = 0
      const total = Math.max(1, totalWrites - failedBlocks.length)

      for (const job of jobs) {
        const trailerIdx = blocksInSector(job.sector) - 1
        const tPos = job.idxs.indexOf(trailerIdx)
        const newKeyA = tPos >= 0 ? job.datas[tPos].substring(0, 12) : null

        for (let n = 0; n < job.idxs.length; n++) {
          const abs = sectorToBlock(job.sector) + job.idxs[n]
          if (failedBlocks.includes(abs)) continue
          // trailer 本身不读回：它没有「内容」可比对，能读出来就说明写对了
          if (n === tPos) {
            skipped++
            continue
          }

          const kc = writeTrailer && newKeyA && newKeyA !== '000000000000'
            ? { keyType: 'A' as KeyType, key: newKeyA }
            : userKey
              ? { keyType: 'A' as KeyType, key: userKey }
              : job.keyA
                ? { keyType: 'A' as KeyType, key: job.keyA }
                : job.keyB
                  ? { keyType: 'B' as KeyType, key: job.keyB }
                  : null

          if (!kc) {
            skipped++
            continue
          }

          try {
            const back = await dev.readBlock(abs, kc.keyType, kc.key)
            checked++
            if (back.toLowerCase() !== job.datas[n].toLowerCase()) mismatch++
          } catch {
            skipped++
          }
          setProgress(70 + Math.round(((checked + skipped) / total) * 25))
        }
      }

      if (mismatch > 0) {
        throw new Error(`写入后校验失败：${mismatch} 块读回来和写入值不一致`)
      }
      if (checked === 0 && skipped > 0) {
        // 全是跳过：多半是 access bits 禁止读，或者新密钥不可读。
        // 不报错，但也不能说「校验通过」。
        notes.push(`已写入 ${totalWrites - failedBlocks.length} 块，但 ${skipped} 块无法读回核对（访问位限制）`)
      }

      if (failedBlocks.length > 0) {
        const preview = failedBlocks.slice(0, 8).map((b) => `0x${b.toString(16)}`).join(' ')
        const more = failedBlocks.length > 8 ? ' …' : ''
        throw new Error(
          `${failedBlocks.length} 块写入失败：${preview}${more}。`
          + '密钥不对或访问位只读都会这样；其余块已经写进去了。',
        )
      }

      if (notes.length > 0) setErrorMsg(notes.join('；'))
      setProgress(100)
      setStatus('done')
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '写入失败')
      setStatus('error')
    }
  }, [device, channel, lfMode, lfId, lfTarget, jobs, totalWrites, writeTrailer, targetKey, rawOps, source, selectedDump, activeDump, trailerAudit])

  // 能不能写，按通道分开判断。原来是 `getBlocks().length === 0 && !selectedDump`，
  // 用 and 连起来意味着「有选中的 dump 但数据是空的」时按钮仍然可点，
  // 点下去才报「无数据」。
  const canWrite = lfMode
    ? lfId.length === 10
    : channel === 'normal'
      ? jobs.length > 0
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
        <button type="button"
          onClick={() => setLfMode(false)}
          className={`px-4 py-2 rounded-lg text-sm transition-colors border ${
            !lfMode
              ? 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/30'
              : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border)]'
          }`}
        >
          HF 高频
        </button>
        <button type="button"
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
              <button type="button"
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
              <button type="button"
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
                <b>{totalWrites}</b> 块，{writeTrailer ? '写入后不做读回校验' : '写完会逐块读回校验'}。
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
                  同时写入 trailer（KeyA / KeyB / 访问位），{trailerBlocks} 块
                  <span className="text-[var(--warning)]">
                    {' '}—— 访问位写错会让卡片永久锁死；写了 trailer 就不做读回校验（密钥已变）。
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
              <button type="button"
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
                  <button type="button"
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
                <button type="button"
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
        <button type="button"
          onClick={() => (lfMode ? void handleWrite() : setConfirmOpen(true))}
          disabled={!connected || status === 'writing' || status === 'verifying' || !canWrite}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--accent)]/30 hover:bg-[var(--accent)]/25 transition-colors text-sm disabled:opacity-40 disabled:cursor-not-allowed"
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
          <div className="text-sm text-[var(--success)]">
            <div className="flex items-center gap-2">
              <CheckCircle size={16} />
              写入完成
            </div>
            {errorMsg && (
              <div className="mt-2 max-w-md">
                <InlineNotice tone="warn">{errorMsg}</InlineNotice>
              </div>
            )}
          </div>
        )}

        {status === 'error' && (
          <div className="flex items-center gap-2 text-[var(--error)] text-sm">
            <AlertCircle size={16} />
            {errorMsg || '写入失败'}
          </div>
        )}
      </div>

      {/*
       * 写卡是不可撤销的破坏性操作，必须有二次确认。
       * 用原生 <dialog>：焦点陷阱、Esc、backdrop 都由浏览器负责，
       * 不引 Radix / 组件库（为一个弹窗加 200 个依赖不划算）。
       */}
      <dialog
        ref={confirmRef}
        onClose={() => setConfirmOpen(false)}
        onCancel={() => setConfirmOpen(false)}
        aria-labelledby="write-confirm-title"
        className="w-full"
      >
        <div className="p-5 space-y-4">
          <h2 id="write-confirm-title" className="text-base font-semibold text-[var(--text)]">
            写入这张卡？
          </h2>

          <dl className="space-y-1.5 text-xs">
            <div className="flex justify-between gap-4">
              <dt className="text-[var(--text-muted)]">通道</dt>
              <dd className="text-[var(--text-dim)] font-mono">
                {channel === 'normal' ? '普通（按扇区认证写入）' : channel === 'gen1a' ? 'Gen1A 整卡克隆' : 'Gen2 整卡克隆'}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-[var(--text-muted)]">将写入</dt>
              <dd className="text-[var(--text-dim)] font-mono tabular-nums">
                {channel === 'normal' ? `${totalWrites} 块 / ${coveredSectors} 个扇区` : `${rawOps.length} 块（含扇区 trailer）`}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-[var(--text-muted)]">扇区 trailer</dt>
              <dd className="text-[var(--text-dim)] font-mono">
                {channel === 'normal' ? (writeTrailer ? '会写（KeyA/KeyB 与访问位一起替换）' : '不写') : '会写'}
              </dd>
            </div>
          </dl>

          <InlineNotice tone="warn">
            目标卡上这些块原有的数据会被覆盖，写完撤不回来。确认卡片放稳、型号对得上再继续。
          </InlineNotice>

          <div className="flex justify-end gap-2 pt-1">
            <button type="button"
              onClick={() => setConfirmOpen(false)}
              className="px-4 py-2 rounded-lg border border-[var(--border)] text-sm text-[var(--text-dim)] hover:bg-[var(--bg-elevated)] transition-colors"
            >
              取消
            </button>
            <button type="button"
              onClick={() => {
                setConfirmOpen(false)
                void handleWrite()
              }}
              className="px-4 py-2 rounded-lg bg-[var(--accent)]/20 text-[var(--accent)] border border-[var(--accent)]/40 text-sm font-semibold hover:bg-[var(--accent)]/30 transition-colors"
            >
              确认写入
            </button>
          </div>
        </div>
      </dialog>
    </div>
  )
}
