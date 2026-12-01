import { bytes2num } from '@/lib/hex'

export interface ResponseFrame {
  cmd: number
  status: number
  data: Uint8Array | null
}

export interface TagScanResult {
  uid: Uint8Array
  uidLen: number
  atqa: Uint8Array
  sak: number
}

export interface DarksideResult {
  uid: number
  nt: number
  par: Uint8Array
  ks1: Uint8Array
  nr: number
  ar: number
}

export interface NestedDistResult {
  uid: number
  dist: number
}

export interface NestedNtResult {
  nonces: { nt1: number; nt2: number; par: number }[]
}

export interface StaticNestedNtResult {
  uid: number
  nonces: { nt1: number; nt2: number }[]
}

export interface HardNestedNonceResult {
  nonces: { nt_enc1: number; nt_enc2: number; par: number }[]
}

export interface RF08sResult {
  uid: number
  typeA: { nt: number; ntEnc: number; par: number }
  typeB: { nt: number; ntEnc: number; par: number }
}

const CRC_TABLE = [
  0, 4129, 8258, 12387, 16516, 20645, 24774, 28903,
  33032, 37161, 41290, 45419, 49548, 53677, 57806, 61935,
  4657, 528, 12915, 8786, 21173, 17044, 29431, 25302,
  37689, 33560, 45947, 41818, 54205, 50076, 62463, 58334,
  9314, 13379, 1056, 5121, 25830, 29895, 17572, 21637,
  42346, 46411, 34088, 38153, 58862, 62927, 50604, 54669,
  13907, 9842, 5649, 1584, 30423, 26358, 22165, 18100,
  46939, 42874, 38681, 34616, 63455, 59390, 55197, 51132,
  18628, 22757, 26758, 30887, 2112, 6241, 10242, 14371,
  51660, 55789, 59790, 63919, 35144, 39273, 43274, 47403,
  23285, 19156, 31415, 27286, 6769, 2640, 14899, 10770,
  56317, 52188, 64447, 60318, 39801, 35672, 47931, 43802,
  27814, 31879, 19684, 23749, 11298, 15363, 3168, 7233,
  60846, 64911, 52716, 56781, 44330, 48395, 36200, 40265,
  32407, 28342, 24277, 20212, 15891, 11826, 7761, 3696,
  65439, 61374, 57309, 53244, 48923, 44858, 40793, 36728,
  37256, 33193, 45514, 41451, 53516, 49453, 61774, 57711,
  4224, 161, 12482, 8419, 20484, 16421, 28742, 24679,
  33721, 37784, 41979, 46042, 49981, 54044, 58239, 62302,
  689, 4752, 8947, 13010, 16949, 21012, 25207, 29270,
  46570, 42443, 38312, 34185, 62830, 58703, 54572, 50445,
  13538, 9411, 5280, 1153, 29798, 25671, 21540, 17413,
  42971, 47098, 34713, 38840, 59231, 63358, 50973, 55100,
  9939, 14066, 1681, 5808, 26199, 30326, 17941, 22068,
  55628, 51565, 63758, 59695, 39368, 35305, 47498, 43435,
  22596, 18533, 30726, 26663, 6336, 2273, 14466, 10403,
  52093, 56156, 60223, 64286, 35833, 39896, 43963, 48026,
  19061, 23124, 27191, 31254, 2801, 6864, 10931, 14994,
  64814, 60687, 56684, 52557, 48554, 44427, 40424, 36297,
  31782, 27655, 23652, 19525, 15522, 11395, 7392, 3265,
  61215, 65342, 53085, 57212, 44955, 49082, 36825, 40952,
  28183, 32310, 20053, 24180, 11923, 16050, 3793, 7920,
]

function calcCRC16(data: number[] | Uint8Array, start = 0, end?: number): number {
  let crc = 0xFFFF
  const len = end ?? data.length
  for (let i = start; i < len; i++) {
    const idx = ((data[i] ^ (crc >> 8)) & 0xFF)
    crc = CRC_TABLE[idx] ^ (crc << 8)
  }
  return crc & 0xFFFF
}

export class FrameParser {
  private buffer: number[] = []
  private processPos = 0
  private packetCmd = 0
  private cmdStatus = 0
  private dataLength = 0
  private dataCrc16 = 0

  reset(): void {
    this.buffer = []
    this.processPos = 0
    this.packetCmd = 0
    this.cmdStatus = 0
    this.dataLength = 0
    this.dataCrc16 = 0
  }

  append(chunk: Uint8Array): ResponseFrame | null {
    for (const b of chunk) this.buffer.push(b)
    return this.tryParse()
  }

  private tryParse(): ResponseFrame | null {
    const buf = this.buffer
    if (buf.length < 10) return null

    if (this.processPos === 0) {
      if (buf[0] !== 0x01 || buf[1] !== 0x0B) {
        this.reset()
        return null
      }
      this.processPos = 2
      this.packetCmd = buf[this.processPos++]
      if (this.packetCmd === 0) {
        this.reset()
        return null
      }
      this.cmdStatus = buf[this.processPos++]
      this.dataLength = (buf[this.processPos] << 8) | buf[this.processPos + 1]
      this.processPos += 2
      this.dataCrc16 = (buf[this.processPos] << 8) | buf[this.processPos + 1]
      buf[this.processPos] = 0
      buf[this.processPos + 1] = 0
      this.processPos += 2
    }

    if (this.processPos + this.dataLength + 2 > buf.length) return null

    let data: Uint8Array | null = null
    if (this.dataLength > 0) {
      data = new Uint8Array(buf.slice(this.processPos, this.processPos + this.dataLength))
      this.processPos += this.dataLength
    }

    if (buf[this.processPos] !== 0x17 || buf[this.processPos + 1] !== 0x04) {
      this.reset()
      return null
    }
    this.processPos += 2

    const computedCrc = calcCRC16(buf, 0, this.processPos)
    if (computedCrc !== this.dataCrc16) {
      this.reset()
      return null
    }

    const frame: ResponseFrame = {
      cmd: this.packetCmd,
      status: this.cmdStatus,
      data,
    }
    this.reset()
    return frame
  }
}

export function buildFrame(cmd: number, status: number, payload: Uint8Array | null): Uint8Array {
  const payloadLen = payload ? payload.length : 0
  const frame: number[] = []

  frame.push(0x01, 0x0B)
  frame.push(cmd, status)

  frame.push((payloadLen >> 8) & 0xFF, payloadLen & 0xFF)
  frame.push(0, 0) // CRC placeholder at index 6,7

  if (payload) {
    for (const b of payload) frame.push(b)
  }

  frame.push(0x17, 0x04)

  const crc = calcCRC16(frame)
  frame[6] = (crc >> 8) & 0xFF
  frame[7] = crc & 0xFF

  return new Uint8Array(frame)
}

export function parseTagScan(data: Uint8Array): TagScanResult {
  const uidLen = data[10]
  const uid = data.slice(0, uidLen)
  const sak = data[12]
  const atqa = data.slice(13, 15)
  return { uid, uidLen, atqa, sak }
}

export function parseDarkside(data: Uint8Array): DarksideResult {
  return {
    uid: bytes2num(data, 0, 4),
    nt: bytes2num(data, 4, 4),
    par: data.slice(8, 16),
    ks1: data.slice(16, 24),
    nr: bytes2num(data, 24, 4),
    ar: bytes2num(data, 28, 4),
  }
}

export function parseNestedDist(data: Uint8Array): NestedDistResult {
  return {
    uid: bytes2num(data, 0, 4),
    dist: bytes2num(data, 4, 4),
  }
}

export function parseNestedNt(data: Uint8Array): NestedNtResult {
  // 源码 bytes2Nested2Obj 的不变式：(len - 4) % 8 === 0
  // 布局：uid(4) 之后每 8 字节一组 { ntp(4), ks1(4) }
  //   注意：设备给的是 ntp（明文 nonce）和 ks1（密钥流），不是密文。
  //   solver 需要的是密文，所以 nt2 = ntp ^ ks1。
  if (data.length < 12 || (data.length - 4) % 8 !== 0) {
    return { nonces: [] }
  }

  const nonces: { nt1: number; nt2: number; par: number }[] = []
  for (let i = 4; i + 8 <= data.length; i += 8) {
    const ntp = bytes2num(data, i, 4)
    const ks1 = bytes2num(data, i + 4, 4)
    nonces.push({
      nt1: ntp,
      nt2: (ntp ^ ks1) >>> 0,
      par: 0,
    })
  }
  return { nonces }
}

export function parseStaticNestedNt(data: Uint8Array): StaticNestedNtResult {
  const uid = bytes2num(data, 0, 4)
  const nonces: { nt1: number; nt2: number }[] = []
  for (let i = 4; i + 8 <= data.length; i += 8) {
    nonces.push({
      nt1: bytes2num(data, i, 4),
      nt2: bytes2num(data, i + 4, 4),
    })
  }
  return { uid, nonces }
}

export function parseHardNestedNonces(data: Uint8Array): HardNestedNonceResult {
  const nonces: { nt_enc1: number; nt_enc2: number; par: number }[] = []
  for (let i = 0; i + 9 <= data.length; i += 9) {
    nonces.push({
      nt_enc1: bytes2num(data, i, 4),
      nt_enc2: bytes2num(data, i + 4, 4),
      par: data[i + 8],
    })
  }
  return { nonces }
}

export function parseRF08s(data: Uint8Array): RF08sResult {
  return {
    uid: bytes2num(data, 0, 4),
    typeA: {
      nt: bytes2num(data, 4, 4),
      ntEnc: bytes2num(data, 8, 4),
      par: data[12],
    },
    typeB: {
      nt: bytes2num(data, 13, 4),
      ntEnc: bytes2num(data, 17, 4),
      par: data[21],
    },
  }
}
