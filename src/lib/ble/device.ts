import { BleConnection } from './connection'
import {
  cmd14aScan, cmdGetATS, cmdGetFirmwareVersion, cmdGetFactoryOTP,
  cmdGetDeviceName, cmdSizeCheck,
  cmdMf1ReadBlock, cmdMf1WriteBlock, cmdGen1aDetect, cmdMf1WriteSector,
  cmdReadMfNBlock,
  cmdFCheckOneSector, cmdFCheckAllSectors,
  cmdNestedDistDetect, cmdNestedNtCollect,
  cmdStaticNestedNtCollect, cmdDarksideRecovery,
  cmdHardNestedNonces, cmdWeakNestedDetect,
  cmdSTDiffNTLoophole, cmdStaticHardCheck,
  cmdRF08sCheck, cmdRF08sNestedRecovery,
  cmdReadKeyBByKeyA,
  cmdGen1aReadBlock, cmdGen1aWriteBlock, cmdUnlockGen1a,
  cmdGen1aReadBlocks, cmdGen1aWriteBlocks,
  cmdGdmTestValid, cmdGdmReadBlock, cmdGdmWriteBlock,
  cmdReadLF, cmdWriteT55xx, cmdWrite82xx,
  STATUS, statusName,
} from '@/lib/protocol/commands'
import {
  parseTagScan, type ResponseFrame,
} from '@/lib/protocol/parser'
import {
  sectorToBlock, blocksInSector,
  KEY_TYPE_A, KEY_TYPE_B,
} from '@/lib/protocol/mifare'
import { bytes2hex, hex2bytes, chunkArray } from '@/lib/hex'
import type {
  TagInfo, TagType, KeyType, KeyMap, DeviceType,
} from '@/lib/types'
import {
  CardProfile, CARD_PROFILE_LABEL, type CardIdentification,
} from '@/lib/cardtype'

export class NfcDevice {
  readonly ble: BleConnection
  firmwareVersion = ''
  firmwareCode = 0
  serial = ''
  deviceName = ''
  deviceType: DeviceType = 'unknown'

  constructor(ble: BleConnection) {
    this.ble = ble
  }

  get connected(): boolean {
    return this.ble.connected
  }

  async connect(device?: BluetoothDevice): Promise<void> {
    await this.ble.connect(device)
    await this.getDeviceInfo()
  }

  async disconnect(): Promise<void> {
    await this.ble.disconnect()
  }

  private async getDeviceInfo(): Promise<void> {
    try {
      const fwResp = await this.ble.sendCommand(cmdGetFirmwareVersion(), 2000)
      if (fwResp.data && fwResp.data.length >= 2) {
        this.firmwareCode = (fwResp.data[0] << 8) | fwResp.data[1]
        this.firmwareVersion = `${fwResp.data[0]}.${fwResp.data[1]}`
      }
    } catch { /* non-critical */ }

    try {
      const otpResp = await this.ble.sendCommand(cmdGetFactoryOTP(), 2000)
      if (otpResp.data && otpResp.status === STATUS.FLASH_OPERATE_OK) {
        this.serial = bytes2hex(otpResp.data, 0, 16).toLowerCase()
      }
    } catch { /* non-critical */ }

    try {
      const nameResp = await this.ble.sendCommand(cmdGetDeviceName(), 2000)
      if (nameResp.data && nameResp.status === STATUS.FLASH_OPERATE_OK) {
        this.deviceName = new TextDecoder().decode(nameResp.data)
      }
    } catch { /* non-critical */ }

    const name = (this.deviceName || this.ble.deviceName).toLowerCase()
    if (name.includes('svip')) this.deviceType = 'svipcopy'
    else if (name.includes('mini') || name.includes('rcopy')) this.deviceType = 'minicopy'
  }

  /**
   * 卡型判定。顺序与判据照搬小程序 A()：
   *   0x58 容量 → 0x55 Gen1A → (fw≥1.3) 0x72 GDM → (fw≥1.9) 0x83 RF08S
   *             → 0x38 nonce 类型（0=weak / 36=static / 37=hard）
   *
   * 最后一步才区分「普通 M1 / StaticNested / HardNested」，它是设备在不认证
   * 的情况下对 PRNG 行为的探测 —— 比我们自己按 SAK 猜要可靠得多。
   */
  async identifyCard(): Promise<CardIdentification> {
    const trace: string[] = []
    let maxBlock: number | null = null

    try {
      const r = await this.ble.sendCommand(cmdSizeCheck(), 3000)
      if (r.status === STATUS.HF_TAG_OK && r.data?.length) {
        maxBlock = r.data[0]
        trace.push(`0x58 容量: max_block=${maxBlock}`)
      } else {
        trace.push(`0x58 容量: ${statusName(r.status)}`)
      }
    } catch {
      trace.push('0x58 容量: 超时')
    }

    const done = (profile: CardProfile): CardIdentification => ({
      profile, label: CARD_PROFILE_LABEL[profile], maxBlock, trace,
    })

    // Gen1a：后门卡，UID 可写，读写不需要密钥
    try {
      const r = await this.ble.sendCommand(cmdGen1aDetect(), 3000)
      trace.push(`0x55 Gen1A: ${statusName(r.status)}`)
      if (r.status === STATUS.HF_TAG_OK) return done(CardProfile.GEN1A)
    } catch { trace.push('0x55 Gen1A: 超时') }

    // GDM（CUID / Gen2 滚动码），固件 ≥ v1.3（code 259）
    if ((this.firmwareCode ?? 0) >= 259) {
      try {
        const r = await this.ble.sendCommand(cmdGdmTestValid(), 3000)
        trace.push(`0x72 GDM: ${statusName(r.status)}`)
        if (r.status === STATUS.HF_TAG_OK) return done(CardProfile.GDM)
      } catch { trace.push('0x72 GDM: 超时') }
    }

    // FM11RF08S（三代无漏洞），固件 ≥ v1.9（code 265）
    if ((this.firmwareCode ?? 0) >= 265) {
      try {
        const r = await this.checkRF08s()
        trace.push(`0x83 RF08S: ${statusName(r.status)}`)
        if (r.status === STATUS.HF_TAG_OK) return done(CardProfile.RF08S)
      } catch { trace.push('0x83 RF08S: 超时') }
    }

    // nonce 行为：0=weak，36=static，37=hard
    try {
      const r = await this.ble.sendCommand(cmdWeakNestedDetect(), 4000)
      trace.push(`0x38 nonce: ${statusName(r.status)}`)
      if (r.status === STATUS.HF_TAG_OK) return done(CardProfile.WEAK)
      if (r.status === STATUS.NESTED_TAG_IS_STATIC) return done(CardProfile.STATIC)
      if (r.status === STATUS.NESTED_TAG_IS_HARD) return done(CardProfile.HARD)
    } catch { trace.push('0x38 nonce: 超时') }

    return done(CardProfile.MAYBE)
  }

  async scanTag(): Promise<TagInfo> {
    const resp = await this.ble.sendCommand(cmd14aScan(), 3000)
    if (resp.status !== STATUS.HF_TAG_OK || !resp.data) {
      throw new Error(`Tag scan failed: status 0x${resp.status.toString(16)}`)
    }
    const scan = parseTagScan(resp.data)
    const uidHex = bytes2hex(scan.uid)
    let ats: string | undefined
    try {
      const atsResp = await this.ble.sendCommand(cmdGetATS(), 1500)
      if (atsResp.status === STATUS.HF_TAG_OK && atsResp.data?.length) {
        ats = bytes2hex(atsResp.data)
      }
    } catch { /* no ATS */ }

    // SAK-based sector count (reliable)
    let sectorCount = 16
    if ((scan.sak & 0x18) === 0x18) sectorCount = 40      // 4K: SAK bit 3+4
    else if (scan.sak === 0x09) sectorCount = 5            // Mini
    else if ((scan.sak & 0x08) !== 0) sectorCount = 16     // 1K

    // SIZE_CHECK as fallback for non-standard cards
    if (sectorCount === 16) {
      try {
        const sizeResp = await this.ble.sendCommand(cmdSizeCheck(), 1500)
        if (sizeResp.status === STATUS.HF_TAG_OK && sizeResp.data) {
          const maxBlock = sizeResp.data[0]
          if (maxBlock > 0) {
            const detected = maxBlock <= 64
              ? Math.ceil((maxBlock + 1) / 4)
              : 40
            if (detected > sectorCount) sectorCount = detected
          }
        }
      } catch { /* keep SAK-based count */ }
    }

    const tagType = this.detectTagType(scan.sak, sectorCount)

    return {
      uid: uidHex,
      uidHex,
      atqa: bytes2hex(scan.atqa),
      sak: bytes2hex(new Uint8Array([scan.sak])),
      ats,
      tagType,
      sectorCount,
    }
  }

  private detectTagType(sak: number, sectors: number): TagType {
    if ((sak & 0x08) !== 0) return sectors > 16 ? 2 : 1 // MF1_4K or MF1_1K
    if ((sak & 0x20) !== 0) return 4 // NTAG-like
    return 0 // UNKNOWN
  }

  async readBlock(block: number, keyType: KeyType, key: string): Promise<string> {
    const kt = keyType === 'A' ? KEY_TYPE_A : KEY_TYPE_B
    const resp = await this.ble.sendCommand(cmdMf1ReadBlock(block, kt, hex2bytes(key)), 3000)
    if (resp.status !== STATUS.HF_TAG_OK || !resp.data) {
      throw new Error(`Read block ${block} failed: 0x${resp.status.toString(16)}`)
    }
    // 0x45/0x48/0x49 系列在数据前带 2 字节成功位图。单块读如果也带，就是 18 字节；
    // 之前一律按 16 字节返回，遇到带头的情况会多出 4 个 hex 字符，下游按 32 字符
    // 校验就整块丢掉了。
    if (resp.data.length >= 18) {
      if ((resp.data[0] & 1) === 0) throw new Error(`Read block ${block} failed: bitmap says unreadable`)
      return bytes2hex(resp.data.slice(2, 18))
    }
    return bytes2hex(resp.data)
  }

  async writeBlock(block: number, keyType: KeyType, key: string, data: string): Promise<void> {
    const kt = keyType === 'A' ? KEY_TYPE_A : KEY_TYPE_B
    const resp = await this.ble.sendCommand(
      cmdMf1WriteBlock(block, kt, hex2bytes(key), hex2bytes(data)), 3000,
    )
    if (resp.status !== STATUS.HF_TAG_OK) {
      throw new Error(`Write block ${block} failed: 0x${resp.status.toString(16)}`)
    }
  }

  /**
   * 批量写一个扇区的若干块（0x47），一次最多 16 块。
   *
   * 返回「扇区内块索引 → 是否写入成功」。应答 data 是位图，bit=1 表示成功 ——
   * 注意这和读扇区不同，读的 data 是块内容。
   *
   * 认证失败（0x6 MF_ERRAUTH）会走 throw；部分块写失败不会，看返回值。
   */
  async writeSector(
    sector: number, keyType: KeyType, key: string,
    blockIdxs: number[], datas: string[],
  ): Promise<Record<number, boolean>> {
    if (blockIdxs.length !== datas.length) {
      throw new Error(`块索引 ${blockIdxs.length} 个、数据 ${datas.length} 组，数量不一致`)
    }
    if (blockIdxs.length === 0) return {}
    if (blockIdxs.length > 16) {
      throw new Error(`一次最多写 16 块，收到 ${blockIdxs.length}`)
    }

    const kt = keyType === 'A' ? KEY_TYPE_A : KEY_TYPE_B
    const resp = await this.ble.sendCommand(
      cmdMf1WriteSector(
        sectorToBlock(sector), kt, hex2bytes(key),
        blockIdxs, datas.map((d) => hex2bytes(d)),
      ),
      5000,
    )
    if (resp.status !== STATUS.HF_TAG_OK || !resp.data) {
      throw new Error(`Write sector ${sector} failed: 0x${resp.status.toString(16)}`)
    }

    const result: Record<number, boolean> = {}
    for (let b = 0; b < blocksInSector(sector); b++) {
      const byte = resp.data[b >> 3] ?? 0
      result[b] = ((byte >> (b & 7)) & 1) === 1
    }
    return result
  }

  /**
   * 读整个扇区：0x45 一次拿完，不再逐块 0x44 往返。
   *
   * 响应 = [2 字节成功位图][16 字节 × 块数]，位图按**扇区内**块序号排列
   * （小程序 E(data, idx) 就是这么读的）。原来逐块读有四个代价：4 倍往返、
   * 慢 4 倍、读不出来的块只能全 0 填、而且 0x44 响应格式在小程序里从未被使用，
   * 等于没有参照物。
   */
  async readSector(
    sector: number, keyA: string | null, keyB: string | null,
  ): Promise<string[]> {
    if (!keyA && !keyB) throw new Error(`No key for sector ${sector}`)
    const numBlocks = blocksInSector(sector)

    const bmp = new Uint8Array(2)
    for (let i = 0; i < numBlocks; i++) bmp[(i >> 3) & 1] |= 1 << (i & 7)

    const attempts: { type: KeyType; key: string }[] = []
    if (keyA) attempts.push({ type: 'A', key: keyA })
    if (keyB) attempts.push({ type: 'B', key: keyB })

    let lastErr: unknown
    for (const a of attempts) {
      try {
        const resp = await this.ble.sendCommand(
          cmdReadMfNBlock(sector, a.type === 'A' ? KEY_TYPE_A : KEY_TYPE_B, hex2bytes(a.key), bmp),
          5000,
        )
        if (resp.status !== STATUS.HF_TAG_OK || !resp.data) {
          throw new Error(`status 0x${resp.status.toString(16)}`)
        }
        if (resp.data.length < 2 + numBlocks * 16) {
          throw new Error(`响应只有 ${resp.data.length} 字节，期望 ${2 + numBlocks * 16}`)
        }
        const out: string[] = []
        for (let i = 0; i < numBlocks; i++) {
          const ok = ((resp.data[i >> 3] >> (i & 7)) & 1) === 1
          out.push(ok
            ? bytes2hex(resp.data.slice(2 + i * 16, 2 + i * 16 + 16))
            : '00000000000000000000000000000000')
        }
        return out
      } catch (e) {
        lastErr = e
      }
    }
    throw new Error(`读扇区 ${sector} 失败：${lastErr instanceof Error ? lastErr.message : '未知'}`)
  }

  async readAllSectors(keys: KeyMap): Promise<string[][]> {
    const sectors: string[][] = []
    for (const sectorStr of Object.keys(keys).sort((a, b) => Number(a) - Number(b))) {
      const sector = Number(sectorStr)
      const { keyA, keyB } = keys[sector]
      try {
        sectors[sector] = await this.readSector(sector, keyA, keyB)
      } catch {
        sectors[sector] = []
      }
    }
    return sectors
  }

  async checkKeysOneSector(
    block: number, keyType: KeyType, keys: string[],
  ): Promise<{ found: boolean; keyIndex: number }> {
    const kt = keyType === 'A' ? KEY_TYPE_A : KEY_TYPE_B
    const keyChunks = chunkArray(keys, 80)
    let globalOffset = 0

    for (const chunk of keyChunks) {
      const keyBytes = chunk.map((k) => hex2bytes(k))
      const timeout = Math.max(3000, chunk.length * 100)
      const resp = await this.ble.sendCommand(
        cmdFCheckOneSector(block, kt, keyBytes), timeout,
      )
      if (!resp.data) continue
      if (resp.status === STATUS.HF_TAG_OK && resp.data[0] !== 0xFF) {
        return { found: true, keyIndex: globalOffset + resp.data[0] }
      }
      globalOffset += chunk.length
    }
    return { found: false, keyIndex: -1 }
  }

  async checkAllKeys(
    sectors: number[], keys: string[],
  ): Promise<KeyMap> {
    const keyMap: KeyMap = {}
    for (const s of sectors) keyMap[s] = { keyA: null, keyB: null }

    const bitmap = new Uint8Array(5)
    for (const s of sectors) {
      bitmap[Math.floor(s / 8)] |= (1 << (s % 8))
    }

    const keyBytes = keys.map((k) => hex2bytes(k))
    const keyChunks = chunkArray(keyBytes, 80)

    for (const chunk of keyChunks) {
      const timeout = Math.max(5000, chunk.length * sectors.length * 100)
      const resp = await this.ble.sendCommand(
        cmdFCheckAllSectors(bitmap, chunk), timeout,
      )
      if (!resp.data) continue
      if (resp.status === STATUS.HF_TAG_OK) {
        for (const s of sectors) {
          const offset = s * 2
          if (offset + 1 >= resp.data.length) continue
          const idxA = resp.data[offset]
          const idxB = resp.data[offset + 1]
          if (idxA !== 0xFF && !keyMap[s].keyA) {
            keyMap[s].keyA = bytes2hex(chunk[idxA])
          }
          if (idxB !== 0xFF && !keyMap[s].keyB) {
            keyMap[s].keyB = bytes2hex(chunk[idxB])
          }
        }
      }

      const allFound = sectors.every(
        (s) => keyMap[s].keyA !== null && keyMap[s].keyB !== null,
      )
      if (allFound) break
    }

    return keyMap
  }

  async tryReadKeyBByKeyA(keyMap: KeyMap): Promise<KeyMap> {
    const sectorsNeedingKeyB: number[] = []
    const keysA: Uint8Array[] = []

    for (const [sStr, sk] of Object.entries(keyMap)) {
      const s = Number(sStr)
      if (sk.keyA && !sk.keyB) {
        sectorsNeedingKeyB.push(s)
        keysA.push(hex2bytes(sk.keyA))
      }
    }
    if (sectorsNeedingKeyB.length === 0) return keyMap

    const bitmap = new Uint8Array(5)
    for (const s of sectorsNeedingKeyB) {
      bitmap[Math.floor(s / 8)] |= (1 << (s % 8))
    }

    const resp = await this.ble.sendCommand(cmdReadKeyBByKeyA(bitmap, keysA), 5000)
    if (resp.status === STATUS.HF_TAG_OK && resp.data) {
      let keyIdx = 0
      for (const s of sectorsNeedingKeyB) {
        const byteBit = resp.data[Math.floor(s / 8)] & (1 << (s % 8))
        if (byteBit) {
          keyMap[s].keyB = bytes2hex(resp.data, 5 + keyIdx * 6, 6)
          keyIdx++
        }
      }
    }
    return keyMap
  }

  async detectNonceType(
    _block: number, _keyType: number, _key: Uint8Array,
  ): Promise<'weak' | 'static' | 'hard' | 'static_hard'> {
    const resp = await this.ble.sendCommand(cmdWeakNestedDetect(), 2000)
    switch (resp.status) {
      case STATUS.HF_TAG_OK: return 'weak'
      case STATUS.NESTED_TAG_IS_STATIC: return 'static'
      case STATUS.NESTED_TAG_IS_HARD: return 'hard'
      default: return 'hard'
    }
  }

  async collectDarkside(
    block: number, keyType: number, firstRun: number, retries: number,
  ): Promise<ResponseFrame> {
    return this.ble.sendCommand(
      cmdDarksideRecovery(block, keyType, firstRun, retries),
      retries * 1000 + 5000,
    )
  }

  async collectNestedDist(
    block: number, keyType: number, key: Uint8Array,
  ): Promise<ResponseFrame> {
    return this.ble.sendCommand(cmdNestedDistDetect(block, keyType, key), 3000)
  }

  async collectNestedNt(
    srcBlock: number, srcType: number, srcKey: Uint8Array,
    dstBlock: number, dstType: number,
  ): Promise<ResponseFrame> {
    return this.ble.sendCommand(
      cmdNestedNtCollect(srcBlock, srcType, srcKey, dstBlock, dstType), 5000,
    )
  }

  async collectStaticNestedNt(
    srcBlock: number, srcType: number, srcKey: Uint8Array,
    dstBlock: number, dstType: number,
  ): Promise<ResponseFrame> {
    return this.ble.sendCommand(
      cmdStaticNestedNtCollect(srcBlock, srcType, srcKey, dstBlock, dstType), 5000,
    )
  }

  async collectHardNestedNonces(
    firstRun: boolean,
    srcBlock: number, srcType: number, srcKey: Uint8Array,
    dstBlock: number, dstType: number,
  ): Promise<ResponseFrame> {
    return this.ble.sendCommand(
      cmdHardNestedNonces(firstRun, srcBlock, srcType, srcKey, dstBlock, dstType), 30000,
    )
  }

  async detectStaticNTVariables(
    block: number, keyType: number, key: Uint8Array,
  ): Promise<ResponseFrame> {
    return this.ble.sendCommand(cmdSTDiffNTLoophole(block, keyType, key), 3000)
  }

  async detectStaticHard(
    block: number, keyType: number, key: Uint8Array,
  ): Promise<ResponseFrame> {
    return this.ble.sendCommand(cmdStaticHardCheck(block, keyType, key), 3000)
  }

  async checkRF08s(): Promise<ResponseFrame> {
    return this.ble.sendCommand(cmdRF08sCheck(), 3000)
  }

  async collectRF08sNonces(block: number): Promise<ResponseFrame> {
    return this.ble.sendCommand(cmdRF08sNestedRecovery(block), 5000)
  }

  // === Gen1A (UID magic card) ===

  /** 0x55：是不是 Gen1a 魔术卡（有后门，读写不需要密钥） */
  async detectGen1a(): Promise<boolean> {
    const resp = await this.ble.sendCommand(cmdGen1aDetect(), 3000)
    return resp.status === STATUS.HF_TAG_OK
  }

  async unlockGen1a(): Promise<boolean> {
    const resp = await this.ble.sendCommand(cmdUnlockGen1a(), 2000)
    return resp.status === STATUS.HF_TAG_OK
  }

  async gen1aReadBlock(block: number): Promise<string> {
    const resp = await this.ble.sendCommand(cmdGen1aReadBlock(block), 3000)
    if (resp.status !== STATUS.HF_TAG_OK || !resp.data) {
      throw new Error(`Gen1A read block ${block} failed`)
    }
    return bytes2hex(resp.data)
  }

  /**
   * Gen1a 整卡读取：0x49 批量，一次 16 块，响应前 2 字节是成功位图。
   * 小程序走的就是这条（requestRDBLMoreGen1ATag(f, 16, ...)，按 max_block+1 循环）。
   * 返回 null 表示该块被位图标记为读取失败 —— 不再用全 0 冒充数据。
   */
  async gen1aReadAll(totalBlocks: number): Promise<(string | null)[]> {
    const out: (string | null)[] = new Array(totalBlocks).fill(null)
    for (let start = 0; start < totalBlocks; start += 16) {
      const count = Math.min(16, totalBlocks - start)
      const resp = await this.ble.sendCommand(cmdGen1aReadBlocks(start, count), 6000)
      if (resp.status !== STATUS.HF_TAG_OK || !resp.data || resp.data.length < 2) {
        throw new Error(`Gen1A 批量读 ${start} 失败: 0x${resp.status.toString(16)}`)
      }
      for (let i = 0; i < count; i++) {
        const ok = ((resp.data[i >> 3] >> (i & 7)) & 1) === 1
        const off = 2 + i * 16
        out[start + i] = ok && resp.data.length >= off + 16
          ? bytes2hex(resp.data.slice(off, off + 16))
          : null
      }
    }
    return out
  }

  /**
   * Gen1a 整卡写：0x51，一次 16 块。返回写入失败的绝对块号。
   *
   * 块 0 必须单独用 0x50 写：0x51 的起始块号传 0 时固件直接回 PAR_ERR(0x60)，
   * 因为 0 号块是厂商块，走的是另一条校验路径。小程序的写法也一样 ——
   * `requestWRBLOnceGen1ATag(0, e[0])` 先单写 0，然后 `e.slice(s, s+16)` 从 1 开始批量。
   */
  async gen1aWriteAll(startBlock: number, datas: string[]): Promise<number[]> {
    const failed: number[] = []
    let i = 0

    if (startBlock === 0 && datas.length > 0) {
      try {
        await this.gen1aWriteBlock(0, datas[0])
      } catch {
        failed.push(0)
      }
      i = 1
    }

    for (; i < datas.length; i += 16) {
      const batch = datas.slice(i, i + 16)
      const resp = await this.ble.sendCommand(
        cmdGen1aWriteBlocks(startBlock + i, batch.map(hex2bytes)), 6000,
      )
      if (resp.status !== STATUS.HF_TAG_OK || !resp.data) {
        throw new Error(`Gen1A 批量写 ${startBlock + i} 失败: 0x${resp.status.toString(16)}`)
      }
      for (let k = 0; k < batch.length; k++) {
        const ok = ((resp.data[k >> 3] ?? 0) >> (k & 7) & 1) === 1
        if (!ok) failed.push(startBlock + i + k)
      }
    }
    return failed
  }

  async gen1aWriteBlock(block: number, data: string): Promise<void> {
    const resp = await this.ble.sendCommand(
      cmdGen1aWriteBlock(block, hex2bytes(data)), 3000,
    )
    if (resp.status !== STATUS.HF_TAG_OK) {
      throw new Error(`Gen1A write block ${block} failed`)
    }
  }

  // === Gen2 / CUID (GDM) ===

  async gdmTestValid(): Promise<boolean> {
    const resp = await this.ble.sendCommand(cmdGdmTestValid(), 2000)
    return resp.status === STATUS.HF_TAG_OK
  }

  async gdmReadBlock(block: number): Promise<string> {
    const resp = await this.ble.sendCommand(cmdGdmReadBlock(block), 3000)
    if (resp.status !== STATUS.HF_TAG_OK || !resp.data) {
      throw new Error(`GDM read block ${block} failed`)
    }
    return bytes2hex(resp.data)
  }

  async gdmWriteBlock(block: number, data: string): Promise<void> {
    const resp = await this.ble.sendCommand(
      cmdGdmWriteBlock(block, hex2bytes(data)), 3000,
    )
    if (resp.status !== STATUS.HF_TAG_OK) {
      throw new Error(`GDM write block ${block} failed`)
    }
  }

  // === LF ===

  async readLF(): Promise<{ id: string }> {
    const resp = await this.ble.sendCommand(cmdReadLF(), 5000)
    if (resp.status !== STATUS.LF_TAG_OK || !resp.data || resp.data.length < 5) {
      throw new Error('LF read failed')
    }
    return { id: bytes2hex(resp.data, 0, 5) }
  }

  async writeT55xx(id: string): Promise<void> {
    const idBytes = hex2bytes(id)
    const blocks = this.em4100ToT55xxBlocks(idBytes)
    const resp = await this.ble.sendCommand(cmdWriteT55xx(blocks), 5000)
    if (resp.status !== STATUS.LF_TAG_OK) {
      throw new Error('T5577 write failed')
    }
  }

  async write82xx(id: string): Promise<void> {
    const idBytes = hex2bytes(id)
    const blocks = this.em4100ToT55xxBlocks(idBytes)
    const resp = await this.ble.sendCommand(cmdWrite82xx(blocks), 5000)
    if (resp.status !== STATUS.LF_TAG_OK) {
      throw new Error('8265 write failed')
    }
  }

  private em4100ToT55xxBlocks(id: Uint8Array): Uint8Array[] {
    // T55xx block 0: config word for EM4100 emulation
    // RF/64, Manchester, 64 bits
    const config = new Uint8Array([0x00, 0x14, 0x80, 0x40])
    // Build 64-bit EM4100 data stream
    const bits = new Uint8Array(8)
    // Header: 9 bits of 1
    bits[0] = 0xFF
    bits[1] = 0x80
    let bitPos = 9
    for (let i = 0; i < 5; i++) {
      const nibbleH = (id[i] >> 4) & 0x0F
      const nibbleL = id[i] & 0x0F
      for (const nibble of [nibbleH, nibbleL]) {
        let parity = 0
        for (let b = 3; b >= 0; b--) {
          const bit = (nibble >> b) & 1
          parity ^= bit
          bits[Math.floor(bitPos / 8)] |= (bit << (7 - (bitPos % 8)))
          bitPos++
        }
        bits[Math.floor(bitPos / 8)] |= (parity << (7 - (bitPos % 8)))
        bitPos++
      }
    }
    // Column parity (4 bits)
    for (let col = 0; col < 4; col++) {
      let p = 0
      for (let row = 0; row < 10; row++) {
        const rowStart = 9 + row * 5
        const bpos = rowStart + col
        p ^= (bits[Math.floor(bpos / 8)] >> (7 - (bpos % 8))) & 1
      }
      bits[Math.floor(bitPos / 8)] |= (p << (7 - (bitPos % 8)))
      bitPos++
    }
    // Stop bit = 0 (already 0)

    const block1 = bits.slice(0, 4)
    const block2 = bits.slice(4, 8)
    return [config, block1, block2]
  }
}
