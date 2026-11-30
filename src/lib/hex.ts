export function bytes2hex(bytes: Uint8Array | number[], offset = 0, length?: number): string {
  const len = length ?? (bytes.length - offset)
  let hex = ''
  for (let i = offset; i < offset + len; i++) {
    hex += ('00' + (bytes[i] & 0xff).toString(16)).slice(-2)
  }
  return hex.toUpperCase()
}

export function hex2bytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16)
  }
  return bytes
}

export function num2bytes(num: number, len: number): Uint8Array {
  const bytes = new Uint8Array(len)
  for (let i = len - 1; i >= 0; i--) {
    bytes[i] = num & 0xff
    num >>>= 8
  }
  return bytes
}

export function bytes2num(bytes: Uint8Array | number[], offset: number, len: number): number {
  let num = 0
  for (let i = 0; i < len; i++) {
    num = (num << 8) | (bytes[offset + i] & 0xff)
  }
  return num >>> 0
}

export function calcBcc(uid: Uint8Array): number {
  let bcc = 0
  for (const b of uid) bcc ^= b
  return bcc
}

export function isValidHexKey(key: string): boolean {
  return /^[0-9a-fA-F]{12}$/.test(key)
}

export function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size))
  }
  return chunks
}
