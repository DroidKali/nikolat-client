import { useState, useCallback } from 'react'
import { Download, Play, CreditCard, Save } from 'lucide-react'
import { HexViewer } from '@/components/HexViewer'
import { useDevice } from '@/lib/hooks/useDevice'
import { wallet } from '@/lib/wallet/store'
import { TagType } from '@/lib/types'
import type { KeyMap, CardDump } from '@/lib/types'
import { hex2bytes } from '@/lib/hex'
import { buildKeyDict } from '@/lib/keydict'
import { blocksInSector, sectorToBlock } from '@/lib/protocol/mifare'

const tagTypeNames: Record<TagType, string> = {
  [TagType.UNKNOWN]: '未知',
  [TagType.MF1_1K]: 'MIFARE Classic 1K',
  [TagType.MF1_4K]: 'MIFARE Classic 4K',
  [TagType.MF1_MINI]: 'MIFARE Mini',
  [TagType.NTAG]: 'NTAG',
  [TagType.EM410X]: 'EM4100',
}

export function ReadCardPage() {
  const { device, connected, tagInfo, scanTag } = useDevice()
  const [data, setData] = useState<string[][] | null>(null)
  const [keys, setKeys] = useState<KeyMap | null>(null)
  const [reading, setReading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exportFormat, setExportFormat] = useState<'eml' | 'bin'>('eml')

  const handleRead = useCallback(async () => {
    if (!device?.connected || !tagInfo) return
    setReading(true)
    setProgress(0)
    setData(null)
    setKeys(null)
    setSaved(false)
    setError(null)

    try {
      const sc = tagInfo.sectorCount
      const sectors = Array.from({ length: sc }, (_, i) => i)

      // 字典来自设置页（可增删、已持久化）。之前这里用的是常量 DEFAULT_KEYS，
      // 所以在设置里加多少把都没用 —— 「加上了还是读不到」就是这么来的。
      const { dict, fromSettings, fromHistory, historyEnabled } = await buildKeyDict()
      const keyMap = await device.checkAllKeys(sectors, dict)
      const anyKey = sectors.some(s => keyMap[s]?.keyA || keyMap[s]?.keyB)

      // 一个扇区都认证不上时试 0x55：Gen1a 魔术卡有后门，整卡直读，不要密钥。
      let gen1a = false
      if (!anyKey) {
        try { gen1a = await device.detectGen1a() } catch { gen1a = false }
      }

      const sectorData: string[][] = []

      if (gen1a) {
        for (let s = 0; s < sc; s++) {
          setProgress(Math.round(((s + 1) / sc) * 100))
          const base = sectorToBlock(s)
          const n = blocksInSector(s)
          const blocks: string[] = []
          for (let b = 0; b < n; b++) {
            try {
              blocks.push((await device.gen1aReadBlock(base + b)).toLowerCase())
            } catch {
              blocks.push('')
            }
          }
          // trailer 里就写着 KeyA / KeyB，顺手填进 keyMap，后面保存/写卡能直接用
          const trailer = blocks[n - 1]
          if (trailer && trailer.length === 32) {
            const ka = trailer.slice(0, 12)
            const kb = trailer.slice(20, 32)
            keyMap[s] = {
              keyA: ka === '000000000000' ? null : ka,
              keyB: kb === '000000000000' ? null : kb,
            }
          }
          sectorData[s] = blocks
        }
        setKeys({ ...keyMap })
      } else {
        if (!anyKey) {
          throw new Error(
            `试了 ${dict.length} 把密钥（设置 ${fromSettings}`
            + `${historyEnabled ? ` + 卡包历史 ${fromHistory}` : ''}），`
            + '没有任何扇区认证通过，而且这张卡不是 Gen1a 魔术卡。'
            + '请把这张卡的真实密钥加进设置，或先去「破解」页跑一次。',
          )
        }
        setKeys(keyMap)
        for (let s = 0; s < sc; s++) {
          setProgress(Math.round(((s + 1) / sc) * 100))
          const sk = keyMap[s]
          if (!sk?.keyA && !sk?.keyB) {
            sectorData[s] = []
            continue
          }
          try {
            const blocks = await device.readSector(s, sk.keyA, sk.keyB)
            // trailer 里的 KeyA 设备可能返回全 0，用认证时的真实值补上
            const trailerIdx = blocks.length - 1
            if (blocks[trailerIdx]) {
              const trailer = blocks[trailerIdx]
              const accessBits = trailer.substring(12, 20)
              const realKeyA = sk.keyA ?? '000000000000'
              const realKeyB = sk.keyB ?? trailer.substring(20, 32)
              blocks[trailerIdx] = realKeyA + accessBits + realKeyB
            }
            sectorData[s] = blocks
          } catch {
            sectorData[s] = []
          }
        }
      }

      setData(sectorData)
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败')
    } finally {
      setReading(false)
    }
  }, [device, tagInfo])

  const handleSave = useCallback(async () => {
    if (!data || !tagInfo || !keys) return
    const dump: CardDump = {
      id: crypto.randomUUID(),
      name: `Card_${tagInfo.uid}`,
      uid: tagInfo.uid,
      tagType: tagInfo.tagType,
      sectorCount: tagInfo.sectorCount,
      keys,
      data,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    await wallet.save(dump)
    setSaved(true)
  }, [data, tagInfo, keys])

  const handleExport = useCallback(() => {
    if (!data || !tagInfo) return
    let blob: Blob
    let ext: string
    if (exportFormat === 'bin') {
      const blocks = data.flat()
      const bytes = new Uint8Array(blocks.length * 16)
      blocks.forEach((b, i) => bytes.set(hex2bytes(b), i * 16))
      blob = new Blob([bytes], { type: 'application/octet-stream' })
      ext = 'bin'
    } else {
      blob = new Blob([data.flat().join('\n')], { type: 'text/plain' })
      ext = 'eml'
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${tagInfo.uid}_dump.${ext}`
    a.click()
  }, [data, tagInfo, exportFormat])

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {!connected && (
        <div className="flex flex-col items-center py-12 sm:py-20 text-[var(--text-muted)]">
          <CreditCard size={48} strokeWidth={1} />
          <span className="mt-4 text-sm">请先连接设备</span>
        </div>
      )}

      {connected && !tagInfo && (
        <div className="flex flex-col items-center py-12 sm:py-20 text-[var(--text-muted)]">
          <CreditCard size={48} strokeWidth={1} />
          <span className="mt-4 text-sm">未检测到标签</span>
          <button
            onClick={() => { scanTag() }}
            className="mt-4 px-4 py-2 rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors text-sm"
          >
            扫描
          </button>
        </div>
      )}

      {connected && tagInfo && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 sm:gap-3">
            {[
              { label: 'UID', value: tagInfo.uid },
              { label: 'ATQA', value: tagInfo.atqa },
              { label: 'SAK', value: tagInfo.sak },
              { label: '类型', value: tagTypeNames[tagInfo.tagType] },
              { label: '扇区', value: tagInfo.sectorCount.toString() },
            ].map(({ label, value }) => (
              <div key={label} className="p-3 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]">
                <div className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider">{label}</div>
                <div className="text-sm font-semibold text-[var(--primary)] mt-1 font-mono">{value}</div>
              </div>
            ))}
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-[var(--error)]/10 border border-[var(--error)]/30 text-sm text-[var(--error)]">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <button
              onClick={() => { handleRead() }}
              disabled={reading}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors text-sm disabled:opacity-50"
            >
              {reading ? <CreditCard size={16} className="animate-pulse" /> : <Play size={16} />}
              {reading ? `${progress}%` : '全部读取'}
            </button>

            {data && (
              <>
                <select
                  value={exportFormat}
                  onChange={(e) => setExportFormat(e.target.value as 'eml' | 'bin')}
                  className="px-2 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-xs text-[var(--text)] outline-none"
                >
                  <option value="eml">EML</option>
                  <option value="bin">BIN</option>
                </select>
                <button
                  onClick={handleExport}
                  className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] hover:border-[var(--primary)]/50 transition-colors text-sm text-[var(--text-dim)]"
                >
                  <Download size={16} />
                  <span className="hidden sm:inline">导出</span>
                </button>
                <button
                  onClick={() => { handleSave() }}
                  disabled={saved}
                  className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] hover:border-[var(--success)]/50 transition-colors text-sm text-[var(--text-dim)] disabled:opacity-50"
                >
                  <Save size={16} />
                  <span className="hidden sm:inline">{saved ? '已保存' : '保存'}</span>
                </button>
              </>
            )}

            {reading && (
              <div className="w-full sm:flex-1 h-1.5 bg-[var(--border)] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[var(--primary)] rounded-full transition-all duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
            )}
          </div>

          {data && <HexViewer data={data} />}

          {!data && !reading && (
            <div className="flex flex-col items-center py-12 sm:py-20 text-[var(--text-muted)]">
              <CreditCard size={48} strokeWidth={1} />
              <span className="mt-4 text-sm">将标签放在读卡器上</span>
            </div>
          )}
        </>
      )}
    </div>
  )
}
