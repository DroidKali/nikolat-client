import { sectorToBlock } from './mifare'

export const CMD = {
  SCAN_TAG_FIELD: 0x33,
  AUTH_MF_USE_522: 0x43,
  READ_MF_1_BLOCK: 0x44,
  READ_MF_N_BLOCK: 0x45,
  WRITE_MF_1_BLOCK: 0x46,
  WRITE_MF_N_BLOCK: 0x47,
  READ_GEN1A_1_BLOCK: 0x48,
  READ_GEN1A_N_BLOCK: 0x49,
  WRITE_GEN1A_1_BLOCK: 0x50,
  WRITE_GEN1A_N_BLOCK: 0x51,
  UNLOCK_GEN1A_TAG: 0x52,
  UPLOCK_GEN1A_TAG: 0x53,
  FCHK_ALL_SECTOR: 0x54,
  GEN1A_DETECT: 0x55,
  ATS_GET: 0x56,
  NT_CHECK: 0x57,
  SIZE_CHECK: 0x58,
  READ_SOME_KEYB: 0x59,
  MF_KNOWN_CHECK: 0x60,
  ST_NT2_VAR_DETECT: 0x61,
  ST_NT2_VAR_COLLECT: 0x62,
  GET_FIRMWARE_VERSION: 0x63,
  FACTROY_OTP_SET: 0x66,
  FACTROY_OTP_GET: 0x67,
  DEVICE_NAME_SET: 0x68,
  DEVICE_NAME_GET: 0x69,
  NESTED_DETDIST: 0x30,
  NESTED_DEFAULT: 0x31,
  FCHK_ONE_SECTOR: 0x32,
  DARKSIDE_RECOVER: 0x34,
  ANTENNA_DELAY: 0x35,
  DARKSIDE_DETECT: 0x36,
  STATICNESTED_DETECT: 0x37,
  WEAKNESTED_DETECT: 0x38,
  READER_LF: 0x39,
  WRITE_82XX: 0x40,
  CHIP_UNIQUE_ID: 0x41,
  WRITE_55XX: 0x42,
  NESTED_CORE2: 0x70,
  RAW_14A_CMD: 0x71,
  GDM_TEST_VALID: 0x72,
  GDM_READ_BLOCK_ONCE: 0x73,
  GDM_READ_BLOCK_MULT: 0x74,
  GDM_WRITE_BLOCK_ONCE: 0x75,
  GDM_WRITE_BLOCK_MULT: 0x76,
  HARD_NONCES_ACQUIRE: 0x77,
  STATIC_HARD_CHECK: 0x78,
  DEVICE_CONFIG_GET: 0x80,
  DEVICE_CONFIG_SET: 0x81,
  RF08S_2X1NT: 0x82,
  RF08S_CHECK: 0x83,
} as const

export const STATUS = {
  HF_TAG_OK: 0,
  HF_ERRSTAT: 2,
  HF_ERRCRC: 3,
  HF_ERRBCC: 5,
  HF_ERRPARITY: 7,
  DARKSIDE_CANT_FIXED_NT: 32,
  DARKSIDE_LUCK_AUTH_OK: 33,
  DARKSIDE_NACK_NO_SEND: 34,
  DARKSIDE_TAG_CHANGED: 35,
  NESTED_TAG_IS_STATIC: 36,
  NESTED_TAG_IS_HARD: 37,
  DARKSIDE_TASK_RETRY_MAX: 39,
  UNREADABLE_ENCRYPTED_MF1: 41,
  ST_NT2_VARIABLES: 44,
  DECRYPTOR_SERVER_ERROR: 47,
  DECRYPTOR_COMPUTER_ERROR: 48,
  DECRYPTOR_CPU_MAX_EXCEED: 49,
  STATIC_HARD: 51,
  LF_TAG_OK: 64,
  FLASH_OPERATE_OK: 102,
} as const

/**
 * 状态码 → 人话。
 *
 * 之前 UI 只判断 `data.length < 32` 就报「无数据」，把所有失败原因糊成一团：
 * 「卡片不支持 darkside」（32/34）、「卡片被移动了」（35）、「真的一时没采到」
 * 看起来一模一样，只能盲试。名字直接取自小程序的状态表，不是自己编的。
 */
const STATUS_NAMES: Record<number, string> = {
  0: '成功',
  1: '未检测到卡片',
  2: '卡片移开过快',
  3: 'CRC 校验异常',
  4: '卡片冲突',
  5: '异或校验错误',
  6: '密钥错误（MF_ERRAUTH）',
  7: '奇偶校验错误',
  8: '不支持的卡片类型',
  10: '参数错误',
  32: '新型全加密卡（darkside 不适用）',
  33: '非全加密卡，拿到了幸运认证',
  34: '新型全加密卡（设备未发送）',
  35: '卡片被移动或更换',
  36: '静态 NT 卡',
  37: 'Hard 卡（无法预测 NT）',
  39: 'darkside 超过重试上限',
  41: '无法读取的加密 M1',
  44: 'ST NT2 可变卡',
  47: '解密服务器错误',
  48: '解密端错误',
  49: '解密 CPU 超限',
  51: '静态 Hard 卡',
  64: 'LF 卡就绪',
  102: '操作成功',
}

export function statusName(status: number): string {
  const n = STATUS_NAMES[status]
  return n ? `${n} (0x${status.toString(16)})` : `未知状态 0x${status.toString(16)}`
}

export function cmd14aScan(): { cmd: number; data: null } {
  return { cmd: CMD.SCAN_TAG_FIELD, data: null }
}

export function cmdGetATS(): { cmd: number; data: null } {
  return { cmd: CMD.ATS_GET, data: null }
}

export function cmdNtCheck(): { cmd: number; data: null } {
  return { cmd: CMD.NT_CHECK, data: null }
}

export function cmdSizeCheck(): { cmd: number; data: null } {
  return { cmd: CMD.SIZE_CHECK, data: null }
}

export function cmdGetFirmwareVersion(): { cmd: number; data: null } {
  return { cmd: CMD.GET_FIRMWARE_VERSION, data: null }
}

export function cmdGetDeviceConfig(): { cmd: number; data: null } {
  return { cmd: CMD.DEVICE_CONFIG_GET, data: null }
}

export function cmdGetDeviceName(): { cmd: number; data: null } {
  return { cmd: CMD.DEVICE_NAME_GET, data: null }
}

export function cmdGetFactoryOTP(): { cmd: number; data: null } {
  return { cmd: CMD.FACTROY_OTP_GET, data: null }
}

export function cmdMf1Auth(block: number, keyType: number, key: Uint8Array): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(8)
  data[0] = keyType
  data[1] = block
  data.set(key, 2)
  return { cmd: CMD.AUTH_MF_USE_522, data }
}

export function cmdMf1ReadBlock(block: number, keyType: number, key: Uint8Array): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(8)
  data[0] = keyType
  data[1] = block
  data.set(key, 2)
  return { cmd: CMD.READ_MF_1_BLOCK, data }
}

export function cmdMf1WriteBlock(
  block: number, keyType: number, key: Uint8Array, blockData: Uint8Array,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(24)
  data[0] = keyType
  data[1] = block
  data.set(key, 2)
  data.set(blockData, 8)
  return { cmd: CMD.WRITE_MF_1_BLOCK, data }
}

/**
 * 批量写一个扇区里的若干块（0x47）。
 *
 * 载荷：[keyType | sectorToBlock(sector) | key6 | bmpLo bmpHi | data16 × n]
 *
 * 和读扇区一样，第二个字节传的是 **扇区起始绝对块号**（sectorToBlock），
 * 不是扇区号 —— 4K 卡的后 8 个扇区里这两者并不相等。
 * bmp 则是「扇区内块索引」的位图（0..15），与小程序 requestWRBLMoreStandard 一致。
 */
export function cmdMf1WriteSector(
  sectorBlock: number,
  keyType: number,
  key: Uint8Array,
  blockIdxs: number[],
  datas: Uint8Array[],
): { cmd: number; data: Uint8Array } {
  const bmp = [0, 0]
  for (const i of blockIdxs) {
    if (i < 0 || i > 15) throw new Error(`块索引超出范围：${i}`)
    bmp[(i >> 3) & 1] |= 1 << (i & 7)
  }

  const data = new Uint8Array(2 + 6 + 2 + datas.length * 16)
  let p = 0
  data[p++] = keyType
  data[p++] = sectorBlock
  data.set(key, p)
  p += 6
  data[p++] = bmp[0]
  data[p++] = bmp[1]
  for (const d of datas) {
    data.set(d, p)
    p += 16
  }
  return { cmd: CMD.WRITE_MF_N_BLOCK, data }
}

export function cmdFCheckOneSector(
  block: number, keyType: number, keys: Uint8Array[],
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(2 + keys.length * 6)
  data[0] = keyType
  data[1] = block
  keys.forEach((k, i) => data.set(k, 2 + i * 6))
  return { cmd: CMD.FCHK_ONE_SECTOR, data }
}

export function cmdFCheckAllSectors(
  sectorBitmap: Uint8Array, keys: Uint8Array[],
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(5 + keys.length * 6)
  data.set(sectorBitmap, 0)
  keys.forEach((k, i) => data.set(k, 5 + i * 6))
  return { cmd: CMD.FCHK_ALL_SECTOR, data }
}

export function cmdNestedDistDetect(
  block: number, keyType: number, key: Uint8Array,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(8)
  data[0] = keyType
  data[1] = block
  data.set(key, 2)
  return { cmd: CMD.NESTED_DETDIST, data }
}

export function cmdNestedNtCollect(
  srcBlock: number, srcType: number, srcKey: Uint8Array,
  dstBlock: number, dstType: number,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(10)
  data[0] = srcType
  data[1] = srcBlock
  data.set(srcKey, 2)
  data[8] = dstType
  data[9] = dstBlock
  return { cmd: CMD.NESTED_DEFAULT, data }
}

export function cmdStaticNestedNtCollect(
  srcBlock: number, srcType: number, srcKey: Uint8Array,
  dstBlock: number, dstType: number,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(10)
  data[0] = srcType
  data[1] = srcBlock
  data.set(srcKey, 2)
  data[8] = dstType
  data[9] = dstBlock
  return { cmd: CMD.ST_NT2_VAR_COLLECT, data }
}

export function cmdDarksideRecovery(
  block: number, keyType: number, firstRun: number, retries: number,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(4)
  data[0] = keyType
  data[1] = block
  data[2] = firstRun
  data[3] = retries
  return { cmd: CMD.DARKSIDE_RECOVER, data }
}

export function cmdNestedCore2(
  firstRun: boolean,
  srcBlock: number, srcType: number, srcKey: Uint8Array,
  dstBlock: number, dstType: number,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(11)
  data[0] = firstRun ? 1 : 0
  data[1] = srcType
  data[2] = srcBlock
  data.set(srcKey, 3)
  data[9] = dstType
  data[10] = dstBlock
  return { cmd: CMD.NESTED_CORE2, data }
}

export function cmdHardNestedNonces(
  firstRun: boolean,
  srcBlock: number, srcType: number, srcKey: Uint8Array,
  dstBlock: number, dstType: number,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(11)
  data[0] = firstRun ? 1 : 0
  data[1] = srcType
  data[2] = srcBlock
  data.set(srcKey, 3)
  data[9] = dstType
  data[10] = dstBlock
  return { cmd: CMD.HARD_NONCES_ACQUIRE, data }
}

export function cmdWeakNestedDetect(): { cmd: number; data: null } {
  return { cmd: CMD.WEAKNESTED_DETECT, data: null }
}

export function cmdStaticNestedDetect(): { cmd: number; data: null } {
  return { cmd: CMD.STATICNESTED_DETECT, data: null }
}

export function cmdDarksideDetect(): { cmd: number; data: null } {
  return { cmd: CMD.DARKSIDE_DETECT, data: null }
}

export function cmdStaticHardCheck(
  block: number, keyType: number, key: Uint8Array,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(8)
  data[0] = keyType
  data[1] = block
  data.set(key, 2)
  return { cmd: CMD.STATIC_HARD_CHECK, data }
}

export function cmdSTDiffNTLoophole(
  block: number, keyType: number, key: Uint8Array,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(8)
  data[0] = keyType
  data[1] = block
  data.set(key, 2)
  return { cmd: CMD.ST_NT2_VAR_DETECT, data }
}

export function cmdReadKeyBByKeyA(
  sectorBitmap: Uint8Array, keysA: Uint8Array[],
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(5 + keysA.length * 6)
  data.set(sectorBitmap, 0)
  keysA.forEach((k, i) => data.set(k, 5 + i * 6))
  return { cmd: CMD.READ_SOME_KEYB, data }
}

export function cmdGen1aDetect(): { cmd: number; data: null } {
  return { cmd: CMD.GEN1A_DETECT, data: null }
}

export function cmdRF08sCheck(): { cmd: number; data: null } {
  return { cmd: CMD.RF08S_CHECK, data: null }
}

export function cmdRF08sNestedRecovery(block: number): { cmd: number; data: Uint8Array } {
  return { cmd: CMD.RF08S_2X1NT, data: new Uint8Array([block]) }
}

export function cmdReadMfNBlock(
  sector: number, keyType: number, key: Uint8Array, blockBitmap: Uint8Array,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(10)
  data[0] = keyType
  data[1] = sectorToBlock(sector)
  data.set(key, 2)
  data.set(blockBitmap, 8)
  return { cmd: CMD.READ_MF_N_BLOCK, data }
}

export function cmdGen1aReadBlock(block: number): { cmd: number; data: Uint8Array } {
  return { cmd: CMD.READ_GEN1A_1_BLOCK, data: new Uint8Array([block]) }
}

/**
 * 0x49：Gen1a 批量读。
 * 载荷 [起始块号, 块数]，响应 = [2 字节成功位图][每块 16 字节]。
 *
 * 这是小程序实际使用的那条（app-service.js: requestRDBLMoreGen1ATag(f, 16, ...)）。
 * 0x48 单块读在小程序里一次都没被调用过，响应格式无法从源码确认 —— 所以别用。
 */
export function cmdGen1aReadBlocks(
  startBlock: number, count: number,
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(2)
  data[0] = startBlock
  data[1] = count
  return { cmd: CMD.READ_GEN1A_N_BLOCK, data }
}

/**
 * 0x51：Gen1a 批量写。
 *
 * 载荷：[起始块号, **块数**, data16 × 块数]，响应是 2 字节成功位图。
 *
 * 第二个字节是块数，不能省 —— 之前只发了 [起始块号, data…]，设备把 data 的第一个
 * 字节当成了块数，于是整帧解析失败，回 PAR_ERR（0x60 = 96）。
 * 对照小程序 requestWRBLMoreNoKeyRequire：`n.push(t, r.length)` 然后才是数据。
 */
export function cmdGen1aWriteBlocks(
  startBlock: number, datas: Uint8Array[],
): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(2 + datas.length * 16)
  data[0] = startBlock
  data[1] = datas.length
  datas.forEach((d, i) => data.set(d.slice(0, 16), 2 + i * 16))
  return { cmd: CMD.WRITE_GEN1A_N_BLOCK, data }
}

export function cmdGen1aWriteBlock(block: number, blockData: Uint8Array): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(1 + blockData.length)
  data[0] = block
  data.set(blockData, 1)
  return { cmd: CMD.WRITE_GEN1A_1_BLOCK, data }
}

export function cmdUnlockGen1a(): { cmd: number; data: null } {
  return { cmd: CMD.UNLOCK_GEN1A_TAG, data: null }
}

// === GDM (Gen2/CUID) ===

export function cmdGdmTestValid(): { cmd: number; data: null } {
  return { cmd: CMD.GDM_TEST_VALID, data: null }
}

export function cmdGdmReadBlock(block: number): { cmd: number; data: Uint8Array } {
  return { cmd: CMD.GDM_READ_BLOCK_ONCE, data: new Uint8Array([block]) }
}

export function cmdGdmWriteBlock(block: number, blockData: Uint8Array): { cmd: number; data: Uint8Array } {
  const data = new Uint8Array(1 + blockData.length)
  data[0] = block
  data.set(blockData, 1)
  return { cmd: CMD.GDM_WRITE_BLOCK_ONCE, data }
}

// === LF ===

export function cmdReadLF(): { cmd: number; data: null } {
  return { cmd: CMD.READER_LF, data: null }
}

export function cmdWriteT55xx(blocks: Uint8Array[], resetPwd?: Uint8Array): { cmd: number; data: Uint8Array } {
  const blockCount = blocks.length
  const hasPwd = resetPwd ? 1 : 0
  const data = new Uint8Array(2 + blockCount * 4 + (hasPwd ? 4 : 0))
  data[0] = blockCount
  data[1] = hasPwd
  for (let i = 0; i < blockCount; i++) {
    data.set(blocks[i], 2 + i * 4)
  }
  if (resetPwd) {
    data.set(resetPwd, 2 + blockCount * 4)
  }
  return { cmd: CMD.WRITE_55XX, data }
}

export function cmdWrite82xx(blocks: Uint8Array[]): { cmd: number; data: Uint8Array } {
  const blockCount = blocks.length
  const data = new Uint8Array(1 + blockCount * 4)
  data[0] = blockCount
  for (let i = 0; i < blockCount; i++) {
    data.set(blocks[i], 1 + i * 4)
  }
  return { cmd: CMD.WRITE_82XX, data }
}

export function cmdRaw14a(
  config: {
    readResponse?: boolean
    appendCRC?: boolean
    bitsFrame?: boolean
    autoSelect?: boolean
    keepField?: boolean
    checkRespCRC?: boolean
    bitsNumber?: number
    respTimeout?: number
  },
  payload?: Uint8Array,
): { cmd: number; data: Uint8Array } {
  const header = new Uint8Array(9)
  header[0] = config.readResponse !== false ? 1 : 0
  header[1] = config.appendCRC !== false ? 1 : 0
  header[2] = config.bitsFrame ? 1 : 0
  header[3] = config.autoSelect ? 1 : 0
  header[4] = config.keepField ? 1 : 0
  header[5] = config.checkRespCRC ? 1 : 0
  header[6] = config.bitsNumber ?? 0
  const timeout = config.respTimeout ?? 250
  header[7] = (timeout >> 8) & 0xff
  header[8] = timeout & 0xff

  if (payload && payload.length > 0) {
    const data = new Uint8Array(9 + payload.length)
    data.set(header, 0)
    data.set(payload, 9)
    return { cmd: CMD.RAW_14A_CMD, data }
  }
  return { cmd: CMD.RAW_14A_CMD, data: header }
}
