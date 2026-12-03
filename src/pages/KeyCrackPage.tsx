import { useState, useCallback, useRef } from 'react'
import { Square, Zap } from 'lucide-react'
import { KeyMapGrid } from '@/components/KeyMapGrid'
import { AttackLog } from '@/components/AttackLog'
import type { LogEntry } from '@/components/AttackLog'
import { useDevice } from '@/lib/hooks/useDevice'
import { DEFAULT_KEYS, AttackType } from '@/lib/types'
import type { KeyMap, DarksideData, NestedData, StaticNestedData } from '@/lib/types'
import { CryptoSolver } from '@/lib/crypto'
import { hex2bytes, bytes2hex } from '@/lib/hex'
import {
  parseDarkside, parseNestedDist, parseNestedNt,
  parseStaticNestedNt,
} from '@/lib/protocol/parser'
import { STATUS, statusName } from '@/lib/protocol/commands'

const attackOptions = [
  { value: 'auto', label: '自动' },
  { value: AttackType.DARKSIDE, label: 'Darkside' },
  { value: AttackType.NESTED, label: 'Nested' },
  { value: AttackType.STATIC_NESTED, label: 'Static Nested' },
  { value: AttackType.HARDNESTED, label: 'Hardnested' },
]

function mkLog(level: LogEntry['level'], message: string): LogEntry {
  return { time: Date.now(), level, message }
}

function initKeyMap(sectorCount: number): KeyMap {
  const keys: KeyMap = {}
  for (let i = 0; i < sectorCount; i++) {
    keys[i] = { keyA: null, keyB: null }
  }
  return keys
}

export function KeyCrackPage() {
  const { device, connected, tagInfo, scanTag } = useDevice()
  const totalSectors = tagInfo?.sectorCount ?? 16
  const [keyMap, setKeyMap] = useState<KeyMap>(() => initKeyMap(totalSectors))
  const [strategy, setStrategy] = useState('auto')
  const [running, setRunning] = useState(false)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [inProgress, setInProgress] = useState<Set<number>>(new Set())
  const abortRef = useRef(false)
  const solverRef = useRef(new CryptoSolver())

  const addLog = useCallback((entry: LogEntry) => {
    setLogs(prev => [...prev, entry])
  }, [])

  const handleStart = useCallback(async () => {
    if (!device?.connected || !tagInfo) return
    abortRef.current = false
    setRunning(true)
    setLogs([])
    setKeyMap(initKeyMap(tagInfo.sectorCount))
    setInProgress(new Set())

    addLog(mkLog('info', '开始密钥恢复...'))
    addLog(mkLog('info', `策略: ${strategy}`))
    addLog(mkLog('info', `标签: ${tagInfo.uid} (${tagInfo.sectorCount} 扇区)`))

    try {
      const sectors = Array.from({ length: tagInfo.sectorCount }, (_, i) => i)
      // fchk 是「路由判断」，不是「必需步骤」：命中任何一把钥匙，nested 都比
      // darkside 快得多也稳得多。但明确选了 Darkside 就不该跑 —— 全加密卡必然
      // 全灭，32 扇区 × N 把钥匙只是白等，日志里那句「找到 0/32」还会让人以为
      // 策略根本没生效。
      let fchkResult: KeyMap = initKeyMap(tagInfo.sectorCount)
      if (strategy === AttackType.DARKSIDE) {
        addLog(mkLog('info', '策略=Darkside：跳过字典扫描（darkside 本身不需要密钥；想先试默认密钥请选「自动」）'))
      } else {
        addLog(mkLog('info', `尝试 ${DEFAULT_KEYS.length} 个默认密钥 (fchk)...`))
        setInProgress(new Set(sectors))
        fchkResult = await device.checkAllKeys(sectors, DEFAULT_KEYS)

        let foundCount = 0
        for (const s of sectors) {
          const sk = fchkResult[s]
          if (sk.keyA) foundCount++
          if (sk.keyB) foundCount++
        }
        setKeyMap(fchkResult)
        setInProgress(new Set())

        addLog(mkLog('success', `字典攻击: 找到 ${foundCount}/${tagInfo.sectorCount * 2} 个密钥`))

        const allFound = sectors.every(s => fchkResult[s].keyA && fchkResult[s].keyB)
        if (allFound) {
          addLog(mkLog('success', `全部 ${tagInfo.sectorCount * 2} 个密钥已恢复`))
          setRunning(false)
          return
        }

        const sectorsWithKeyA = sectors.filter(s => fchkResult[s].keyA && !fchkResult[s].keyB)
        if (sectorsWithKeyA.length > 0) {
          addLog(mkLog('info', `尝试通过 Key A 读取 ${sectorsWithKeyA.length} 个扇区的 Key B...`))
          try {
            const updated = await device.tryReadKeyBByKeyA(fchkResult)
            setKeyMap(updated)
            let extraFound = 0
            for (const s of sectorsWithKeyA) {
              if (updated[s].keyB) extraFound++
            }
            if (extraFound > 0) {
              addLog(mkLog('success', `通过访问位恢复了 ${extraFound} 个 Key B`))
            }
          } catch {
            // non-critical
          }
        }
      }

      if (abortRef.current) {
        addLog(mkLog('warn', '用户已停止攻击'))
        setRunning(false)
        return
      }

      let knownSector = sectors.find(s => fchkResult[s].keyA || fchkResult[s].keyB)

      if (knownSector === undefined) {
        if (strategy !== 'auto' && strategy !== AttackType.DARKSIDE) {
          addLog(mkLog('error', `无已知密钥：所选策略「${strategy}」需要至少一个已知扇区密钥。改用 Darkside，或选「自动」`))
          setRunning(false)
          return
        }

        addLog(mkLog('info', '无已知密钥，启动 Darkside 攻击...'))

        // 参数对齐小程序 requestDarksideRecovery 的真实调用：p(3, 96, 21, cb)
        //   block=3（不是 0）, keyType=96(KeyA), retries=21
        // 而且它是「循环最多 256 次」—— darkside 靠运气，单轮拿不到可用的
        // 认证响应是常态，不是异常。这里上限 30 轮，采满两组就停。
        const DS_BLOCK = 3
        const DS_RETRIES = 21
        const DS_MAX_ROUNDS = 30

        try {
          setInProgress(new Set([0]))
          const dsData: DarksideData = { uid: 0, keyA: true, block: DS_BLOCK, cores: [] }
          let unsupported = false

          for (let round = 0; round < DS_MAX_ROUNDS && !abortRef.current; round++) {
            const dsResp = await device.collectDarkside(
              DS_BLOCK, 0x60, round === 0 ? 1 : 0, DS_RETRIES,
            )
            const st = dsResp.status
            const len = dsResp.data?.length ?? 0

            // 32/34 两个字面都是「新型全加密卡」：设备已经判定这张卡不走 darkside，
            // 继续重试只是白等。35 是卡被移动了，也值得直接停。
            if (st === STATUS.DARKSIDE_CANT_FIXED_NT || st === STATUS.DARKSIDE_NACK_NO_SEND) {
              addLog(mkLog('error', `Darkside 第 ${round + 1} 轮: ${statusName(st)}`))
              addLog(mkLog('error', '设备判定这张卡不吃 darkside，重试无意义，已停止'))
              unsupported = true
              break
            }
            if (st === STATUS.DARKSIDE_TAG_CHANGED) {
              addLog(mkLog('error', `Darkside 第 ${round + 1} 轮: ${statusName(st)}`))
              addLog(mkLog('error', '卡片离开了感应区，已停止；把卡放稳后重试'))
              unsupported = true
              break
            }

            if (!dsResp.data || len !== 32) {
              const raw = dsResp.data ? bytes2hex(dsResp.data.slice(0, 40)) : '（空）'
              addLog(mkLog('warn', `Darkside 第 ${round + 1} 轮: ${statusName(st)}，返回 ${len} 字节 ${raw}`))
              continue
            }

            const parsed = parseDarkside(dsResp.data)
            if (dsData.cores.length === 0) dsData.uid = parsed.uid
            dsData.cores.push({
              ntp: parsed.nt,
              par: bytes2hex(parsed.par),
              ks1: bytes2hex(parsed.ks1),
              nr: parsed.nr,
              ar: parsed.ar,
            })
            addLog(mkLog(
              'info',
              `Darkside 第 ${round + 1} 轮: 采到第 ${dsData.cores.length} 组`
              + ` (${statusName(st)} nt=${parsed.nt.toString(16).padStart(8, '0')})`,
            ))
            if (dsData.cores.length >= 2) break
          }

          if (!unsupported && dsData.cores.length < 2) {
            addLog(mkLog('error', `Darkside: ${DS_MAX_ROUNDS} 轮只采到 ${dsData.cores.length} 组有效 nonce，不够解算（需要 2 组）`))
            addLog(mkLog('info', 'darkside 靠运气命中，可以多点几次；如果每轮都是 32/34，那就是卡本身不支持'))
          } else if (dsData.cores.length >= 2) {
            addLog(mkLog('info', `求解 Darkside (${dsData.cores.length} 组 nonce)...`))
            const result = await solverRef.current.solve({ type: 'darkside', data: dsData })
            if (result.keys.length > 0) {
              const recovered = result.keys[0]
              addLog(mkLog('success', `Darkside 恢复密钥: ${recovered} (${result.elapsed.toFixed(0)}ms · ${result.engine ?? 'js'})`))

              // 先认证一次再往下走。darkside 的结论是数学推导，但接下来的 nested
              // 完全依赖它；花一次认证换「31 个扇区不会全部白跑」很值。
              // 小程序拿到密钥后也是先 X(verify) 再继续 nested。
              let verified = false
              try {
                const chk = await device.checkAllKeys([0], [recovered])
                verified = !!chk[0]?.keyA
              } catch {
                verified = false
              }

              if (verified) {
                fchkResult = { ...fchkResult, 0: { ...fchkResult[0], keyA: recovered } }
                knownSector = 0
                setKeyMap(prev => ({ ...prev, 0: { ...prev[0], keyA: recovered } }))
                addLog(mkLog('success', 'S00 Key A 认证通过，继续解其余扇区...'))
              } else {
                addLog(mkLog('error', 'Darkside 算出的密钥认证不通过，已停止 —— 不拿未验证的密钥往下走'))
              }
            } else {
              addLog(mkLog('error', 'Darkside: 采到的 nonce 解不出密钥'))
            }
          }

          if (unsupported) {
            addLog(mkLog('info', '这张卡需要：已知任一扇区密钥走 Nested，或 Hardnested（本工具尚未实现）'))
          }
        } catch (e) {
          addLog(mkLog('error', `Darkside 失败: ${e instanceof Error ? e.message : '未知错误'}`))
        }
        setInProgress(new Set())
      }

      if (knownSector !== undefined) {
        const srcKey = fchkResult[knownSector].keyA ?? fchkResult[knownSector].keyB!
        const srcType = fchkResult[knownSector].keyA ? 0x60 : 0x61
        addLog(mkLog('info', `扇区 ${knownSector} 有已知密钥，检测 nonce 类型...`))

        try {
          const srcKeyBytes = hex2bytes(srcKey)
          const nonceType = await device.detectNonceType(
            knownSector * 4, srcType, srcKeyBytes,
          )
          addLog(mkLog('info', `Nonce 类型: ${nonceType}`))

          if (nonceType === 'weak') {
            addLog(mkLog('info', '启动 Nested 攻击...'))
            const distResp = await device.collectNestedDist(knownSector * 4, srcType, srcKeyBytes)
            const distParsed = distResp.data ? parseNestedDist(distResp.data) : null
            if (!distParsed) {
              addLog(mkLog('error', '无法检测 nonce 距离'))
              setRunning(false)
              return
            }
            addLog(mkLog('info', `PRNG 距离: ${distParsed.dist}`))

            const missingSectors = sectors.filter(s => !fchkResult[s].keyA || !fchkResult[s].keyB)
            const updatedKeys = { ...fchkResult }

            for (const ms of missingSectors) {
              if (abortRef.current) break
              setInProgress(new Set([ms]))
              const targetBlock = ms * 4

              for (const kt of [0x60, 0x61] as const) {
                const keyField = kt === 0x60 ? 'keyA' : 'keyB'
                if (updatedKeys[ms][keyField]) continue

                try {
                  const resp = await device.collectNestedNt(knownSector * 4, srcType, srcKeyBytes, targetBlock, kt)
                  if (!resp.data || resp.data.length < 9) continue
                  const parsed = parseNestedNt(resp.data)
                  const nestedData: NestedData = {
                    uid: distParsed.uid,
                    dist: distParsed.dist,
                    keyA: kt === 0x60,
                    block: targetBlock,
                    cores: parsed.nonces,
                  }
                  const result = await solverRef.current.solve({ type: 'nested', data: nestedData })
                  if (result.keys.length === 1) {
                    updatedKeys[ms] = { ...updatedKeys[ms], [keyField]: result.keys[0] }
                    setKeyMap({ ...updatedKeys })
                    addLog(mkLog('success', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys[0]} (${result.elapsed.toFixed(0)}ms · ${result.engine ?? 'js'})`))
                  } else if (result.keys.length > 1) {
                    // 单组 nonce 只能压到 2^18 量级，多组交集才算数。
                    // 这里绝不能拿 keys[0] 当真 —— 那只是候选之一。
                    addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys.length} 个候选，无法唯一确定（多采几组 nonce）`))
                  } else {
                    addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: 未找到`))
                  }
                } catch {
                  addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: nested 失败`))
                }
              }
            }
          } else if (nonceType === 'static') {
            addLog(mkLog('info', '启动 Static Nested 攻击...'))
            const missingSectors = sectors.filter(s => !fchkResult[s].keyA || !fchkResult[s].keyB)
            const updatedKeys = { ...fchkResult }

            for (const ms of missingSectors) {
              if (abortRef.current) break
              setInProgress(new Set([ms]))
              const targetBlock = ms * 4

              for (const kt of [0x60, 0x61] as const) {
                const keyField = kt === 0x60 ? 'keyA' : 'keyB'
                if (updatedKeys[ms][keyField]) continue

                try {
                  const resp = await device.collectStaticNestedNt(knownSector * 4, srcType, srcKeyBytes, targetBlock, kt)
                  if (!resp.data || resp.data.length < 12) continue
                  const parsed = parseStaticNestedNt(resp.data)
                  const staticData: StaticNestedData = {
                    uid: parsed.uid,
                    keyA: kt === 0x60,
                    block: targetBlock,
                    cores: parsed.nonces,
                  }
                  const result = await solverRef.current.solve({ type: 'staticnested', data: staticData })
                  if (result.keys.length === 1) {
                    updatedKeys[ms] = { ...updatedKeys[ms], [keyField]: result.keys[0] }
                    setKeyMap({ ...updatedKeys })
                    addLog(mkLog('success', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys[0]} (${result.elapsed.toFixed(0)}ms · ${result.engine ?? 'js'})`))
                  } else if (result.keys.length > 1) {
                    addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys.length} 个候选，无法唯一确定（多采几组 nonce）`))
                  } else {
                    addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: 未找到`))
                  }
                } catch {
                  addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: static nested 失败`))
                }
              }
            }
          } else {
            addLog(mkLog('info', '检测到无漏洞卡，启动 Hardnested 攻击...'))
            const missingSectors = sectors.filter(s => !fchkResult[s].keyA || !fchkResult[s].keyB)

            for (const ms of missingSectors) {
              if (abortRef.current) break
              setInProgress(new Set([ms]))
              const targetBlock = ms * 4

              for (const kt of [0x60, 0x61] as const) {
                const keyField = kt === 0x60 ? 'keyA' : 'keyB'
                if (fchkResult[ms][keyField]) continue

                try {
                  addLog(mkLog('info', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: 采集 nonce...`))
                  const resp = await device.collectHardNestedNonces(
                    true, knownSector * 4, srcType, srcKeyBytes, targetBlock, kt,
                  )
                  if (resp.data && resp.data.length > 0) {
                    const result = await solverRef.current.solve({ type: 'hardnested', data: resp.data })
                    if (result.keys.length > 0) {
                      addLog(mkLog('success', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys[0]}`))
                    } else {
                      addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: WASM 模块待实现`))
                    }
                  }
                } catch (e) {
                  addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: hardnested 跳过 —— ${e instanceof Error ? e.message : '未知错误'}`))
                }
              }
            }
          }

          setInProgress(new Set())
        } catch (e) {
          addLog(mkLog('error', `Nonce 检测失败: ${e instanceof Error ? e.message : '未知'}`))
        }
      }

      addLog(mkLog('info', '攻击阶段完成'))
    } catch (e) {
      addLog(mkLog('error', `攻击失败: ${e instanceof Error ? e.message : '未知错误'}`))
    }

    setRunning(false)
    setInProgress(new Set())
  }, [device, tagInfo, strategy, addLog])

  const handleStop = useCallback(() => {
    abortRef.current = true
    setRunning(false)
    setInProgress(new Set())
    addLog(mkLog('warn', '用户已停止攻击'))
  }, [addLog])

  const handleKeyEdit = useCallback((sector: number, type: 'A' | 'B', key: string) => {
    setKeyMap(prev => ({
      ...prev,
      [sector]: {
        ...prev[sector],
        [type === 'A' ? 'keyA' : 'keyB']: key,
      },
    }))
  }, [])

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {!connected && (
        <div className="p-4 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-sm text-[var(--text-muted)] text-center">
          请先连接设备
        </div>
      )}

      {connected && !tagInfo && (
        <div className="p-4 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-center">
          <span className="text-sm text-[var(--text-muted)]">未检测到标签</span>
          <button
            onClick={() => { scanTag() }}
            className="ml-3 px-3 py-1.5 text-xs rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors"
          >
            扫描
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <select
          value={strategy}
          onChange={(e) => setStrategy(e.target.value)}
          disabled={running}
          className="px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-sm text-[var(--text)] outline-none disabled:opacity-50"
        >
          {attackOptions.map(o => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>

        {!running ? (
          <button
            onClick={() => { handleStart() }}
            disabled={!connected || !tagInfo}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors text-sm disabled:opacity-50"
          >
            <Zap size={16} />
            开始攻击
          </button>
        ) : (
          <button
            onClick={handleStop}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--error)]/10 text-[var(--error)] border border-[var(--error)]/30 hover:bg-[var(--error)]/20 transition-colors text-sm"
          >
            <Square size={16} />
            停止
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <KeyMapGrid
          keyMap={keyMap}
          totalSectors={totalSectors}
          onKeyEdit={handleKeyEdit}
          inProgress={inProgress}
        />
        <div>
          <AttackLog entries={logs} />
        </div>
      </div>
    </div>
  )
}
