import { useState, useCallback, useRef } from 'react'
import { Square, Zap } from 'lucide-react'
import { KeyMapGrid } from '@/components/KeyMapGrid'
import { AttackLog } from '@/components/AttackLog'
import type { LogEntry } from '@/components/AttackLog'
import { useDevice } from '@/lib/hooks/useDevice'
import { AttackType, TagType } from '@/lib/types'
import type { KeyMap, DarksideData, NestedData, StaticNestedData } from '@/lib/types'
import { CryptoSolver } from '@/lib/crypto'
import { beep } from '@/lib/feedback'
import { buildKeyDict } from '@/lib/keydict'
import { CardProfile } from '@/lib/cardtype'
import { hex2bytes, bytes2hex } from '@/lib/hex'
import {
  parseDarkside, parseNestedDist, parseNestedNt,
  parseStaticNestedNt, parseRF08s,
} from '@/lib/protocol/parser'
import { STATUS, statusName } from '@/lib/protocol/commands'
import { blocksInSector, sectorToBlock } from '@/lib/protocol/mifare'
import type { NfcDevice } from '@/lib/ble/device'

/**
 * 在一堆候选里找出真正能通过认证的那一把。
 *
 * darkside / nested 给的都只是「数学上成立的候选」，可能不止一个。PM3 同样是
 * 逐个 mf_check_keys()，第一个通过的就是答案。不认证就直接写进 keyMap 是危险
 * 的 —— 那把钥匙接下来会被拿去写卡。
 *
 * 上限 16 条：正常情况候选只有个位数，多到 16 条以上说明数据本身有问题，
 * 与其在这里磨时间，不如把「候选太多」这个事实报给用户。
 */
async function firstWorkingKey(
  dev: NfcDevice, sector: number, keyType: number, candidates: string[],
): Promise<string | null> {
  for (const cand of candidates.slice(0, 16)) {
    try {
      const chk = await dev.checkAllKeys([sector], [cand])
      const ok = keyType === 0x60 ? chk[sector]?.keyA : chk[sector]?.keyB
      if (ok) return ok
    } catch {
      // 单条认证失败不影响下一条
    }
  }
  return null
}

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

/** 浏览器里直接下载一份 JSON（不需要后端） */
function saveJson(filename: string, obj: unknown) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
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
    const TAG_TYPE_NAMES: Record<number, string> = {
      0: '未知 / 非 M1',
      1: 'M1 1K',
      2: 'M1 4K',
      3: 'M1 Mini',
      4: 'NTAG / 14443-4',
      5: 'EM410x',
    }
    addLog(mkLog('info', `标签: ${tagInfo.uid} · ${tagInfo.sectorCount} 扇区 · SAK=${tagInfo.sak} ATQA=${tagInfo.atqa}${tagInfo.ats ? ` ATS=${tagInfo.ats}` : ''}`))
    addLog(mkLog('info', `卡型: ${TAG_TYPE_NAMES[tagInfo.tagType] ?? `未知(${tagInfo.tagType})`}`))

    try {
      const sectors = Array.from({ length: tagInfo.sectorCount }, (_, i) => i)
      // fchk 是「路由判断」，不是「必需步骤」：命中任何一把钥匙，nested 都比
      // darkside 快得多也稳得多。但明确选了 Darkside 就不该跑 —— 全加密卡必然
      // 全灭，32 扇区 × N 把钥匙只是白等，日志里那句「找到 0/32」还会让人以为
      // 策略根本没生效。
      let fchkResult: KeyMap = initKeyMap(tagInfo.sectorCount)

      // ── 先探 Gen1a ────────────────────────────────────────────────
      // 魔术卡（UID 可写）有后门：不需要任何密钥就能读整卡。一条命令就能定性，
      // 而且每个扇区 trailer 里就写着 KeyA/KeyB —— 读出来就等于"破解完成"，
      // 后面的 fchk / darkside / nested 全都白跑。
      //
      // 这一步必须放在最前面：之前它不存在，所以一张 Gen1a 卡会被一路判成
      // "新型全加密卡 → 无解"，而它其实是全场最好读的一张。
      try {
        const sense = await device.identifyCard()
        addLog(mkLog('info', `卡型: ${sense.label}${sense.maxBlock != null ? ` · max_block ${sense.maxBlock}` : ''}`))
        addLog(mkLog('info', `判型依据: ${sense.trace.join(' | ')}`))

        if (sense.profile === CardProfile.GEN1A) {
          addLog(mkLog('success', '检测到 Gen1a 魔术卡（UID 可写 / 有后门）：读写不需要密钥'))
          try { await device.unlockGen1a() } catch { /* 读命令可能自带后门 */ }
          const total = tagInfo.sectorCount

          // 0x49 批量读整卡（一次 16 块，响应前 2 字节是成功位图），
          // 再逐个扇区从 trailer 里取 KeyA/KeyB。逐块 0x48 那条格式没有参照。
          const totalBlocks = total <= 32 ? total * 4 : 256
          const flat = await device.gen1aReadAll(totalBlocks)
          for (let s2 = 0; s2 < total; s2++) {
            const t = flat[sectorToBlock(s2) + blocksInSector(s2) - 1]
            if (!t || t.length !== 32) continue
            const ka = t.slice(0, 12)
            const kb = t.slice(20, 32)
            if (ka !== '000000000000') fchkResult[s2].keyA = ka
            if (kb !== '000000000000') fchkResult[s2].keyB = kb
          }
          setInProgress(new Set())
          setKeyMap({ ...fchkResult })

          const got = sectors.filter(x => fchkResult[x].keyA || fchkResult[x].keyB).length
          addLog(mkLog('success', `从 trailer 直接读出 ${got}/${total} 个扇区的密钥（没有做任何破解）`))
          const sample = fchkResult[sectors.find(x => fchkResult[x].keyA) ?? 0]?.keyA
          if (sample) {
            addLog(mkLog('info', `KeyA 示例: ${sample} —— 加到设置里的字典，普通通道也能直接读写`))
          }
          beep('ok')
          setRunning(false)
          addLog(mkLog('info', '攻击阶段完成'))
          return
        }

        // 不是后门卡，就把「下一步该用哪种攻击」直接说清楚，别再从头试一遍
        if (sense.profile === CardProfile.RF08S) {
          addLog(mkLog('warn', '卡型=三代无漏洞：走 0x82 采集 + 本地 2x1NT，不需要密钥'))
        } else if (sense.profile === CardProfile.GDM) {
          addLog(mkLog('warn', '卡型=GDM 滚动码：读写同样不需要密钥，去「读卡」页直接读'))
        } else if (sense.profile === CardProfile.HARD) {
          addLog(mkLog('warn', '卡型=HardNested：必须先有一把已知密钥，否则无法开始'))
        } else if (sense.profile === CardProfile.STATIC) {
          addLog(mkLog('info', '卡型=StaticNested：需要一把已知密钥才能采 nonce'))
        }
      } catch {
        // 探测失败（老固件/卡片不响应）就当不是魔术卡，继续常规流程
      }

      if (strategy === AttackType.DARKSIDE) {
        addLog(mkLog('info', '策略=Darkside：跳过字典扫描（darkside 本身不需要密钥；想先试默认密钥请选「自动」）'))
      } else {
        // 字典 = 设置页里的那一份（可增删、已持久化）；打开「历史密钥」时
        // 再把卡包里读过的密钥并进去。之前这里直接 import 常量 DEFAULT_KEYS，
        // 所以设置页加的密钥从一开始就没被用过。
        const kd = await buildKeyDict()
        const dict = kd.dict
        addLog(mkLog('info', `字典 ${dict.length} 把（设置 ${kd.fromSettings}${kd.historyEnabled ? ` + 卡包历史 ${kd.fromHistory}` : '，历史密钥未启用'}）`))
        setInProgress(new Set(sectors))
        fchkResult = await device.checkAllKeys(sectors, dict)

        let foundCount = 0
        for (const s of sectors) {
          const sk = fchkResult[s]
          if (sk.keyA) foundCount++
          if (sk.keyB) foundCount++
        }
        setKeyMap(fchkResult)
        setInProgress(new Set())

        addLog(mkLog('success', `字典攻击: 找到 ${foundCount}/${tagInfo.sectorCount * 2} 个密钥`))
        beep(foundCount > 0 ? 'ok' : 'fail')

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

          if (!unsupported && dsData.cores.length === 0) {
            addLog(mkLog('error', `Darkside: ${DS_MAX_ROUNDS} 轮一组有效 par/ks 都没采到`))
            addLog(mkLog('info', 'darkside 靠运气命中，可以多点几次；如果每轮都是 32/34，那就是卡本身不支持'))
          } else if (dsData.cores.length > 0) {
            addLog(mkLog('info', `求解 Darkside (${dsData.cores.length} 组 par/ks)...`))
            const result = await solverRef.current.solve({ type: 'darkside', data: dsData })
            if (result.keys.length === 0) {
              addLog(mkLog('error', 'Darkside: 这组 par/ks 解不出密钥（约 25% 的轮次天然无解，再采一轮即可）'))
            } else {
              // nonce2key 给的是候选集合，不是唯一解：数学上每个都成立，
              // 只有拿去认证才能确定是哪一把（PM3 的 darkside 也是这么筛的）。
              addLog(mkLog('info', `候选 ${result.keys.length} 个（${result.elapsed.toFixed(0)}ms · ${result.engine ?? 'js'}），逐条认证...`))
              const recovered = await firstWorkingKey(device, 0, 0x60, result.keys)

              if (recovered) {
                beep('ok')
                addLog(mkLog('success', `Darkside 恢复并认证通过: ${recovered}`))
                fchkResult = { ...fchkResult, 0: { ...fchkResult[0], keyA: recovered } }
                knownSector = 0
                setKeyMap(prev => ({ ...prev, 0: { ...prev[0], keyA: recovered } }))
                addLog(mkLog('success', 'S00 Key A 认证通过，继续解其余扇区...'))
              } else {
                addLog(mkLog('error', `Darkside 算出的 ${result.keys.length} 个候选全部认证不通过，已停止 —— 不拿未验证的密钥往下走`))
              }
            }
          }

          if (unsupported) {
            // 别急着写「无解」。设备说这张卡不吃 darkside，但 FM11RF08S 也属于
            // 「新型全加密卡」，而它有一条完全不同的路：0x83 判型 + 0x82 采 22 字节
            // → 本地 2x1NT 算密钥，全程不碰厂商云端。
            const fw = device.firmwareCode ?? 0
            addLog(mkLog('info', `探测卡型（0x83 RF08S 检测，固件 ${device.firmwareVersion ?? '?'}，需要 ≥1.9）...`))
            let isRf08s = false
            try {
              const chk = await device.checkRF08s()
              isRf08s = chk.status === STATUS.HF_TAG_OK
              addLog(mkLog(
                isRf08s ? 'success' : 'info',
                `RF08S 检测: ${statusName(chk.status)}${isRf08s ? ' → 是 FM11RF08S' : ' → 不是 FM11RF08S'}`,
              ))
            } catch (e) {
              addLog(mkLog('warn', `RF08S 检测失败: ${e instanceof Error ? e.message : '未知错误'}`))
            }

            if (!isRf08s) {
              // 0x83 是 1.9 才有的命令，老固件会返回错误状态。那种情况下
              // 「不是 RF08S」只是「问不出来」，不能当成结论。
              if (fw < 265) {
                addLog(mkLog('warn', '固件低于 1.9 不支持 0x83 判型，上面的「不是 RF08S」不作数'))
              }
              addLog(mkLog('info', '不是 FM11RF08S：darkside 与三代路径都不适用'))

              // darkside 只能打 M1。这张卡如果压根不是 M1（SAK 带 0x20、
              // 有 ATS，那是 ISO14443-4），hardnested 也一样没用 —— 它只是
              // 另一种「猜 M1 的 Crypto1 密钥」的方法。先说清楚，免得白折腾。
              const isM1 = tagInfo.tagType === TagType.MF1_1K
                || tagInfo.tagType === TagType.MF1_4K
                || tagInfo.tagType === TagType.MF1_MINI
              if (!isM1) {
                addLog(mkLog('warn', `SAK=${tagInfo.sak} ATQA=${tagInfo.atqa}${tagInfo.ats ? ` ATS=${tagInfo.ats}` : ''} 不像标准 M1`))
                addLog(mkLog('warn', '这多半是 CPU 卡 / 14443-4：M1 那一套（含 hardnested）对它都不适用，换工具也没用'))
              } else {
                // 这里必须说准：darkside 是唯一「不需要任何已知密钥」的 M1 攻击。
                // nested / staticnested / hardnested 全部要先有一把能认证成功的
                // 密钥（拿它去和卡片做认证、采目标扇区的 nonce）。所以 0 把密钥
                // 时，hardnested 不是「还没实现」，是「前提根本不成立」。
                addLog(mkLog('warn', 'darkside 是唯一不需要已知密钥的 M1 攻击；它被设备拒绝，而当前 0 把密钥'))
                addLog(mkLog('warn', 'Nested / StaticNested / Hardnested 都要求先有一把能认证的密钥，所以这条路也走不了'))
                addLog(mkLog('info', '结论：这张卡在本设备上无解。换 PM3 也一样 —— 不是工具差，是缺一个入口密钥'))
                beep('fail')
              }
            } else {
              // 0x82 的载荷是块号（小程序 te() 传的是 n.block），block 15 → 扇区 3。
              // 采到的是 uid(4) + A{nt,nt_enc,par} + B{nt,nt_enc,par} 共 22 字节。
              addLog(mkLog('info', '采集 2x1NT（0x82, block 15）...'))
              try {
                const r = await device.collectRF08sNonces(15)
                if (!r.data || r.data.length < 22) {
                  const raw = r.data ? bytes2hex(r.data.slice(0, 40)) : '（空）'
                  addLog(mkLog('warn', `0x82 采集失败: ${statusName(r.status)}，返回 ${r.data?.length ?? 0} 字节 ${raw}`))
                } else {
                  const p = parseRF08s(r.data)
                  const h32 = (v: number) => (v >>> 0).toString(16).padStart(8, '0')
                  const h8 = (v: number) => (v & 0xff).toString(16).padStart(2, '0')
                  const task = {
                    uid: h32(p.uid),
                    keyA: true,
                    block: 15,
                    cores: {
                      typeA: { nt: h32(p.typeA.nt), nt_enc: h32(p.typeA.ntEnc), par: h8(p.typeA.par) },
                      typeB: { nt: h32(p.typeB.nt), nt_enc: h32(p.typeB.ntEnc), par: h8(p.typeB.par) },
                    },
                  }
                  addLog(mkLog('success', `采集完成 uid=${task.uid} A:${task.cores.typeA.nt}/${task.cores.typeA.nt_enc}/${task.cores.typeA.par} B:${task.cores.typeB.nt}/${task.cores.typeB.nt_enc}/${task.cores.typeB.par}`))

                  // 本地 2x1NT：不再需要 bridge.py 或厂商云端。
                  // block 15 属于扇区 3，所以算出来的就是 S03 的 KeyA/KeyB。
                  const sec = 3
                  let got: { keyA: string | null; keyB: string | null } | null = null

                  for (const parBit of [0, 1] as const) {
                    if (abortRef.current || got) break
                    addLog(mkLog('info', `本地求解 2x1NT（par 最低位=${parBit}）...`))
                    try {
                      const res = await solverRef.current.solve({
                        type: 'rf08s',
                        data: {
                          uid: p.uid,
                          ntA: p.typeA.nt, ntEncA: p.typeA.ntEnc,
                          ntB: p.typeB.nt, ntEncB: p.typeB.ntEnc,
                          parBit,
                        },
                      })
                      addLog(mkLog('info', `${res.note ?? '2x1NT'} → ${res.keys.length} 个候选，开始认证`))

                      // 分批认证：候选上万条，一批 2000 条（设备内部 80 把一包），
                      // 每批回一次进度，顺便给「停止」留出响应点。
                      for (let i = 0; i < res.keys.length && !got; i += 2000) {
                        if (abortRef.current) break
                        const part = res.keys.slice(i, i + 2000)
                        const chk = await device.checkAllKeys([sec], part)
                        if (chk[sec]?.keyA || chk[sec]?.keyB) {
                          got = chk[sec]
                        } else {
                          addLog(mkLog('info', `已认证 ${Math.min(i + part.length, res.keys.length)}/${res.keys.length}...`))
                        }
                      }
                    } catch (e) {
                      addLog(mkLog('warn', `2x1NT 求解失败: ${e instanceof Error ? e.message : '未知错误'}`))
                    }
                  }

                  if (got && (got.keyA || got.keyB)) {
                    fchkResult = { ...fchkResult, [sec]: { keyA: got.keyA, keyB: got.keyB } }
                    setKeyMap({ ...fchkResult })
                    knownSector = sec
                    beep('ok')
                    addLog(mkLog('success', `S${sec.toString().padStart(2, '0')} 密钥已恢复：A=${got.keyA ?? '—'} B=${got.keyB ?? '—'}`))
                    addLog(mkLog('info', '继续用 nested 解其余扇区...'))
                  } else {
                    addLog(mkLog('warn', '两种 par 假设都没算出能通过认证的密钥'))
                    saveJson(`rf08s_${h32(p.uid)}.json`, task)
                    addLog(mkLog('info', `已导出 JSON 兜底：python crack/bridge.py rf08s_${h32(p.uid)}.json`))
                  }
                }
              } catch (e) {
                addLog(mkLog('warn', `0x82 采集异常: ${e instanceof Error ? e.message : '未知错误'}`))
              }
            }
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
            sectorToBlock(knownSector), srcType, srcKeyBytes,
          )
          addLog(mkLog('info', `Nonce 类型: ${nonceType}`))

          if (nonceType === 'weak') {
            addLog(mkLog('info', '启动 Nested 攻击...'))
            const distResp = await device.collectNestedDist(sectorToBlock(knownSector), srcType, srcKeyBytes)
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
              const targetBlock = sectorToBlock(ms)

              for (const kt of [0x60, 0x61] as const) {
                const keyField = kt === 0x60 ? 'keyA' : 'keyB'
                if (updatedKeys[ms][keyField]) continue

                try {
                  const resp = await device.collectNestedNt(sectorToBlock(knownSector), srcType, srcKeyBytes, targetBlock, kt)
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
                  const label = `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}`
                  if (result.keys.length === 0) {
                    addLog(mkLog('warn', `${label}: 未找到`))
                  } else if (result.keys.length > 16) {
                    // 设备这次只给了一组 nonce：单组数学上只能压到 2^18 量级，
                    // 逐条认证没有意义。要的是第二组——重试一次通常就有了。
                    addLog(mkLog('warn', `${label}: 只有一组 nonce，候选 ${result.keys.length} 个无法收敛，重试该扇区`))
                  } else {
                    // 候选可能不止一个（数学上都成立），必须认证一次才算数 ——
                    // PM3 的 mf_nested() 也是逐个 mf_check_keys() 后才报成功
                    const verified = await firstWorkingKey(device, ms, kt, result.keys)
                    if (verified) {
                      updatedKeys[ms] = { ...updatedKeys[ms], [keyField]: verified }
                      setKeyMap({ ...updatedKeys })
                      addLog(mkLog('success', `${label}: ${verified} (${result.elapsed.toFixed(0)}ms · ${result.engine ?? 'js'} · ${result.keys.length} 候选)`))
                    } else {
                      addLog(mkLog('warn', `${label}: ${result.keys.length} 个候选全部认证不通过（数据有问题，或这把 key 不属于该扇区）`))
                    }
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
              const targetBlock = sectorToBlock(ms)

              for (const kt of [0x60, 0x61] as const) {
                const keyField = kt === 0x60 ? 'keyA' : 'keyB'
                if (updatedKeys[ms][keyField]) continue

                try {
                  const resp = await device.collectStaticNestedNt(sectorToBlock(knownSector), srcType, srcKeyBytes, targetBlock, kt)
                  if (!resp.data || resp.data.length < 12) continue
                  const parsed = parseStaticNestedNt(resp.data)
                  const staticData: StaticNestedData = {
                    uid: parsed.uid,
                    keyA: kt === 0x60,
                    block: targetBlock,
                    cores: parsed.nonces,
                  }
                  const result = await solverRef.current.solve({ type: 'staticnested', data: staticData })
                  const label = `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}`
                  if (result.keys.length === 0) {
                    addLog(mkLog('warn', `${label}: 未找到`))
                  } else if (result.keys.length > 16) {
                    addLog(mkLog('warn', `${label}: 只有一组 nonce，候选 ${result.keys.length} 个无法收敛，重试该扇区`))
                  } else {
                    const verified = await firstWorkingKey(device, ms, kt, result.keys)
                    if (verified) {
                      updatedKeys[ms] = { ...updatedKeys[ms], [keyField]: verified }
                      setKeyMap({ ...updatedKeys })
                      addLog(mkLog('success', `${label}: ${verified} (${result.elapsed.toFixed(0)}ms · ${result.engine ?? 'js'} · ${result.keys.length} 候选)`))
                    } else {
                      addLog(mkLog('warn', `${label}: ${result.keys.length} 个候选全部认证不通过`))
                    }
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
              const targetBlock = sectorToBlock(ms)

              for (const kt of [0x60, 0x61] as const) {
                const keyField = kt === 0x60 ? 'keyA' : 'keyB'
                if (fchkResult[ms][keyField]) continue

                try {
                  addLog(mkLog('info', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: 采集 nonce...`))
                  const resp = await device.collectHardNestedNonces(
                    true, sectorToBlock(knownSector), srcType, srcKeyBytes, targetBlock, kt,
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
          <button type="button"
            onClick={() => { scanTag() }}
            className="ml-3 px-3 py-1.5 text-xs rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors"
          >
            扫描
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <select
          aria-label="攻击策略"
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
          <button type="button"
            onClick={() => { handleStart() }}
            disabled={!connected || !tagInfo}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors text-sm disabled:opacity-50"
          >
            <Zap size={16} />
            开始攻击
          </button>
        ) : (
          <button type="button"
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
