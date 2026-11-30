import { BleConnection } from './connection'
import {
  cmd14aScan, cmdGetATS, cmdGetFirmwareVersion, cmdGetFactoryOTP,
  cmdGetDeviceName, cmdSizeCheck,
  cmdMf1ReadBlock, cmdMf1WriteBlock,
  cmdFCheckOneSector, cmdFCheckAllSectors,
  cmdNestedDistDetect, cmdNestedNtCollect,
  cmdStaticNestedNtCollect, cmdDarksideRecovery,
  cmdHardNestedNonces, cmdWeakNestedDetect,
  cmdSTDiffNTLoophole, cmdStaticHardCheck,
  cmdRF08sCheck, cmdRF08sNestedRecovery,
  cmdReadKeyBByKeyA,
  STATUS,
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

    let sectorCount = 16
    try {
      const sizeResp = await this.ble.sendCommand(cmdSizeCheck(), 1500)
      if (sizeResp.status === STATUS.HF_TAG_OK && sizeResp.data) {
        const maxBlock = sizeResp.data[0]
        if (maxBlock > 0) {
          sectorCount = maxBlock <= 64 ? Math.floor(maxBlock / 4) : 40
        }
      }
    } catch { /* default 16 */ }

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

  async readSector(
    sector: number, keyA: string | null, keyB: string | null,
  ): Promise<string[]> {
    const numBlocks = blocksInSector(sector)
    const blocks: string[] = []
    const baseBlock = sectorToBlock(sector)
    const key = keyA ?? keyB
    const kt = keyA ? 'A' as KeyType : 'B' as KeyType
    if (!key) throw new Error(`No key for sector ${sector}`)
    for (let i = 0; i < numBlocks; i++) {
      blocks.push(await this.readBlock(baseBlock + i, kt, key))
    }
    return blocks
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
}
