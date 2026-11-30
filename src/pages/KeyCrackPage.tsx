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

const attackOptions = [
  { value: 'auto', label: 'Auto' },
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

    addLog(mkLog('info', 'Starting key recovery...'))
    addLog(mkLog('info', `Strategy: ${strategy}`))
    addLog(mkLog('info', `Tag: ${tagInfo.uid} (${tagInfo.sectorCount} sectors)`))

    // Phase 1: fchk dictionary attack
    addLog(mkLog('info', `Trying ${DEFAULT_KEYS.length} default keys (fchk)...`))
    try {
      const sectors = Array.from({ length: tagInfo.sectorCount }, (_, i) => i)
      setInProgress(new Set(sectors))
      const fchkResult = await device.checkAllKeys(sectors, DEFAULT_KEYS)

      let foundCount = 0
      for (const s of sectors) {
        const sk = fchkResult[s]
        if (sk.keyA) foundCount++
        if (sk.keyB) foundCount++
      }
      setKeyMap(fchkResult)
      setInProgress(new Set())

      addLog(mkLog('success', `Dictionary: ${foundCount}/${tagInfo.sectorCount * 2} keys found`))

      // Check if all keys found
      const allFound = sectors.every(s => fchkResult[s].keyA && fchkResult[s].keyB)
      if (allFound) {
        addLog(mkLog('success', `All ${tagInfo.sectorCount * 2} keys recovered.`))
        setRunning(false)
        return
      }

      // Try to read Key B via Key A (access bits may allow it)
      const sectorsWithKeyA = sectors.filter(s => fchkResult[s].keyA && !fchkResult[s].keyB)
      if (sectorsWithKeyA.length > 0) {
        addLog(mkLog('info', `Trying to read Key B via Key A for ${sectorsWithKeyA.length} sectors...`))
        try {
          const updated = await device.tryReadKeyBByKeyA(fchkResult)
          setKeyMap(updated)
          let extraFound = 0
          for (const s of sectorsWithKeyA) {
            if (updated[s].keyB) extraFound++
          }
          if (extraFound > 0) {
            addLog(mkLog('success', `Recovered ${extraFound} Key B via Key A access bits`))
          }
        } catch {
          // non-critical
        }
      }

      if (abortRef.current) {
        addLog(mkLog('warn', 'Attack stopped by user.'))
        setRunning(false)
        return
      }

      // Phase 2: Find a known key to use as source for nested/darkside
      const knownSector = sectors.find(s => fchkResult[s].keyA || fchkResult[s].keyB)

      if (knownSector === undefined) {
        // No known keys — need darkside attack
        if (strategy !== 'auto' && strategy !== AttackType.DARKSIDE) {
          addLog(mkLog('error', 'No known key found. Darkside attack needed but not selected.'))
          setRunning(false)
          return
        }

        addLog(mkLog('info', 'No known keys. Starting darkside attack...'))
        try {
          setInProgress(new Set([0]))
          const dsData: DarksideData = { uid: 0, keyA: true, block: 0, cores: [] }
          for (let attempt = 0; attempt < 8 && !abortRef.current; attempt++) {
            const dsResp = await device.collectDarkside(0, 0x60, attempt === 0 ? 1 : 0, 15)
            if (!dsResp.data || dsResp.data.length < 32) {
              addLog(mkLog('warn', `Darkside round ${attempt + 1}: no data`))
              continue
            }
            const parsed = parseDarkside(dsResp.data)
            if (attempt === 0) dsData.uid = parsed.uid
            dsData.cores.push({
              ntp: parsed.nt,
              par: bytes2hex(parsed.par),
              ks1: bytes2hex(parsed.ks1),
              nr: parsed.nr,
              ar: parsed.ar,
            })
            addLog(mkLog('info', `Darkside round ${attempt + 1}: nonce collected`))
          }

          if (dsData.cores.length > 0) {
            addLog(mkLog('info', `Solving darkside (${dsData.cores.length} nonces)...`))
            const result = await solverRef.current.solve({ type: 'darkside', data: dsData })
            if (result.keys.length > 0) {
              addLog(mkLog('success', `Darkside recovered key: ${result.keys[0]} (${result.elapsed.toFixed(0)}ms)`))
              setKeyMap(prev => ({ ...prev, [0]: { ...prev[0], keyA: result.keys[0] } }))
            } else {
              addLog(mkLog('error', 'Darkside: no key found from collected nonces'))
            }
          } else {
            addLog(mkLog('error', 'Darkside: tag may not be vulnerable'))
          }
        } catch (e) {
          addLog(mkLog('error', `Darkside failed: ${e instanceof Error ? e.message : 'unknown error'}`))
        }
        setInProgress(new Set())
      } else {
        // Have at least one key — detect nonce type for nested
        const srcKey = fchkResult[knownSector].keyA ?? fchkResult[knownSector].keyB!
        const srcType = fchkResult[knownSector].keyA ? 0x60 : 0x61
        addLog(mkLog('info', `Known key at sector ${knownSector}. Detecting nonce type...`))

        try {
          const srcKeyBytes = hex2bytes(srcKey)
          const nonceType = await device.detectNonceType(
            knownSector * 4, srcType, srcKeyBytes,
          )
          addLog(mkLog('info', `Nonce type: ${nonceType}`))

          if (nonceType === 'weak') {
            addLog(mkLog('info', 'Starting nested attack...'))
            const distResp = await device.collectNestedDist(knownSector * 4, srcType, srcKeyBytes)
            const distParsed = distResp.data ? parseNestedDist(distResp.data) : null
            if (!distParsed) {
              addLog(mkLog('error', 'Failed to detect nonce distance'))
              setRunning(false)
              return
            }
            addLog(mkLog('info', `PRNG distance: ${distParsed.dist}`))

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
                  if (result.keys.length > 0) {
                    updatedKeys[ms] = { ...updatedKeys[ms], [keyField]: result.keys[0] }
                    setKeyMap({ ...updatedKeys })
                    addLog(mkLog('success', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys[0]} (${result.elapsed.toFixed(0)}ms)`))
                  } else {
                    addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: no key from nested`))
                  }
                } catch {
                  addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: nested failed`))
                }
              }
            }
          } else if (nonceType === 'static') {
            addLog(mkLog('info', 'Starting static nested attack...'))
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
                  if (result.keys.length > 0) {
                    updatedKeys[ms] = { ...updatedKeys[ms], [keyField]: result.keys[0] }
                    setKeyMap({ ...updatedKeys })
                    addLog(mkLog('success', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys[0]} (${result.elapsed.toFixed(0)}ms)`))
                  } else {
                    addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: no key from static nested`))
                  }
                } catch {
                  addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: static nested failed`))
                }
              }
            }
          } else {
            addLog(mkLog('info', 'Hard nested tag detected. Starting hard nested attack...'))
            const missingSectors = sectors.filter(s => !fchkResult[s].keyA || !fchkResult[s].keyB)

            for (const ms of missingSectors) {
              if (abortRef.current) break
              setInProgress(new Set([ms]))
              const targetBlock = ms * 4

              for (const kt of [0x60, 0x61] as const) {
                const keyField = kt === 0x60 ? 'keyA' : 'keyB'
                if (fchkResult[ms][keyField]) continue

                try {
                  addLog(mkLog('info', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: collecting hard nested nonces...`))
                  const resp = await device.collectHardNestedNonces(
                    true, knownSector * 4, srcType, srcKeyBytes, targetBlock, kt,
                  )
                  if (resp.data && resp.data.length > 0) {
                    const result = await solverRef.current.solve({ type: 'hardnested', data: resp.data })
                    if (result.keys.length > 0) {
                      addLog(mkLog('success', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: ${result.keys[0]}`))
                    } else {
                      addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: hardnested pending WASM module`))
                    }
                  }
                } catch {
                  addLog(mkLog('warn', `S${ms.toString().padStart(2, '0')} Key ${kt === 0x60 ? 'A' : 'B'}: hard nested failed`))
                }
              }
            }
          }

          setInProgress(new Set())
        } catch (e) {
          addLog(mkLog('error', `Nonce detection failed: ${e instanceof Error ? e.message : 'unknown'}`))
        }
      }

      addLog(mkLog('info', 'Attack phase complete.'))
    } catch (e) {
      addLog(mkLog('error', `Attack failed: ${e instanceof Error ? e.message : 'unknown error'}`))
    }

    setRunning(false)
    setInProgress(new Set())
  }, [device, tagInfo, strategy, addLog])

  const handleStop = useCallback(() => {
    abortRef.current = true
    setRunning(false)
    setInProgress(new Set())
    addLog(mkLog('warn', 'Attack stopped by user.'))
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
          Connect a device first
        </div>
      )}

      {connected && !tagInfo && (
        <div className="p-4 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-center">
          <span className="text-sm text-[var(--text-muted)]">No tag detected</span>
          <button
            onClick={() => { scanTag() }}
            className="ml-3 px-3 py-1.5 text-xs rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors"
          >
            Scan Tag
          </button>
        </div>
      )}

      {/* Controls */}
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
            Attack
          </button>
        ) : (
          <button
            onClick={handleStop}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--error)]/10 text-[var(--error)] border border-[var(--error)]/30 hover:bg-[var(--error)]/20 transition-colors text-sm"
          >
            <Square size={16} />
            Stop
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
