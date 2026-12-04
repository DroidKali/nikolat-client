// === Device Types ===
export type DeviceType = 'minicopy' | 'svipcopy' | 'unknown'

export interface DeviceInfo {
  deviceId: string
  name: string
  type: DeviceType
  rssi: number
  firmwareVersion?: string
  connected: boolean
}

// === BLE Constants ===
export const BLE = {
  SERVICE_UUID: '0000AE00-0000-1000-8000-00805F9B34FB',
  SEND_CHAR: '0000AE01-0000-1000-8000-00805F9B34FB',
  RECV_CHAR: '0000AE02-0000-1000-8000-00805F9B34FB',
  DFU_SERVICE: '0000FE59-0000-1000-8000-00805F9B34FB',
  DFU_CTRL: '8EC90001-F315-4F60-9FB8-838830DAEA50',
  DFU_PACK: '8EC90002-F315-4F60-9FB8-838830DAEA50',
} as const

// === NFC Tag Types ===
export const TagType = {
  UNKNOWN: 0,
  MF1_1K: 1,
  MF1_4K: 2,
  MF1_MINI: 3,
  NTAG: 4,
  EM410X: 5,
} as const
export type TagType = (typeof TagType)[keyof typeof TagType]

export interface TagInfo {
  uid: string
  uidHex: string
  atqa: string
  sak: string
  ats?: string
  tagType: TagType
  sectorCount: number
}

// === Key Types ===
export type KeyType = 'A' | 'B'

export interface SectorKeys {
  keyA: string | null
  keyB: string | null
}

export type KeyMap = Record<number, SectorKeys>

// === Card Dump ===
export interface CardDump {
  id: string
  name: string
  uid: string
  tagType: TagType
  sectorCount: number
  keys: KeyMap
  data: string[][] // data[sector][block] = hex string
  createdAt: number
  updatedAt: number
  folder?: string
}

// === Attack Types ===
export const AttackType = {
  FCHK: 'fchk',
  DARKSIDE: 'darkside',
  NESTED: 'nested',
  STATIC_NESTED: 'staticnested',
  HARDNESTED: 'hardnested',
  RF08S: 'rf08s_2x1nt',
} as const
export type AttackType = (typeof AttackType)[keyof typeof AttackType]

export interface AttackProgress {
  type: AttackType
  total: number
  found: number
  status: 'idle' | 'running' | 'done' | 'error'
  message?: string
}

// === Nested Attack Data ===
export interface NestedNonce {
  nt1: number
  nt2: number
  par: number
}

export interface NestedData {
  uid: number
  dist: number
  keyA: boolean
  block: number
  cores: NestedNonce[]
}

export interface StaticNestedData {
  uid: number
  keyA: boolean
  block: number
  cores: { nt1: number; nt2: number }[]
}

export interface DarksideData {
  uid: number
  keyA: boolean
  block: number
  cores: {
    ntp: number
    par: string
    ks1: string
    nr: number
    ar: number
  }[]
}

/**
 * FM11RF08S 2x1NT：0x82 一次采集给出的两条 trace。
 * par 只用到最低位（奇偶过滤），厂商映射未知，所以由调用方试 0 / 1。
 */
export interface RF08SData {
  uid: number
  ntA: number
  ntEncA: number
  ntB: number
  ntEncB: number
  parBit: 0 | 1
}

// === Crypto Worker Messages ===
/** 引擎选择必须随消息传下去：worker 读不到 main thread 的 localStorage */
export type CryptoEngineName = 'auto' | 'c' | 'rust'

export type CryptoRequest =
  | { type: 'darkside'; data: DarksideData; engine?: CryptoEngineName }
  | { type: 'nested'; data: NestedData; engine?: CryptoEngineName }
  | { type: 'staticnested'; data: StaticNestedData; engine?: CryptoEngineName }
  | { type: 'hardnested'; data: Uint8Array; engine?: CryptoEngineName }
  | { type: 'rf08s'; data: RF08SData; engine?: CryptoEngineName }

export interface CryptoResponse {
  type: string
  keys: string[]
  elapsed: number
  /** 实际用到的实现：'wasm' 或 'js'（回落） */
  engine?: string
  /** 额外说明（候选数、匹配数等），给日志用 */
  note?: string
  /** worker 里抛出的异常信息。有值时 keys 必为空。 */
  error?: string
}

// === Default Keys ===
export const DEFAULT_KEYS = [
  'ffffffffffff', '000000000000', 'a0a1a2a3a4a5',
  'd3f7d3f7d3f7', 'b0b1b2b3b4b5', 'c0c1c2c3c4c5',
  'd0d1d2d3d4d5', 'aabbccddeeff', '1a2b3c4d5e6f',
  '123456789abc', '010203040506', '123456abcdef',
  'abcdef123456', '2612c6de84ca', '707b11fc1481',
  '5c8ff9990da2', 'd01afeeb890a', '75ccb59c9bed',
  '4b791bea7bcc',
  // FM11RF08S backdoor keys (Fudan Microelectronics)
  'a396ef4836ab', 'a31667a8cec1', '518b3354e760',
]
