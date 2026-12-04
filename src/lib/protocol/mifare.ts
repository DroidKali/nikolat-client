export function sectorToBlock(sector: number): number {
  return sector < 32 ? sector * 4 : 128 + (sector - 32) * 16
}

export function blockToSector(block: number): number {
  return block < 128 ? Math.floor(block / 4) : 32 + Math.floor((block - 128) / 16)
}

export function trailBlock(sector: number): number {
  const block = sectorToBlock(sector)
  return block < 128 ? block + 3 : block + 15
}

export function blocksInSector(sector: number): number {
  return sector < 32 ? 4 : 16
}

export function sectorCount(tagBlocks: number): number {
  if (tagBlocks <= 128) return Math.floor(tagBlocks / 4)
  if (tagBlocks === 256) return 40
  throw new Error(`Unsupported block count: ${tagBlocks}`)
}

export function totalBlocks(sectors: number): number {
  if (sectors <= 32) return sectors * 4
  if (sectors === 40) return 256
  throw new Error(`Unsupported sector count: ${sectors}`)
}

export function isTrailerBlock(block: number): boolean {
  return block < 128 ? (block + 1) % 4 === 0 : (block + 1) % 16 === 0
}

export function isFirstBlock(block: number): boolean {
  return block < 128 ? block % 4 === 0 : block % 16 === 0
}

export const KEY_TYPE_A = 0x60
export const KEY_TYPE_B = 0x61

/**
 * 出厂默认访问位（transport configuration）。
 *
 * 对应 PM3 `hf mf restore` 里的 `memcpy(bldata + 6, "\xFF\x07\x80\x69", 4)`：
 * 访问位非法时用它兜底。为什么必须兜底：写一个非法（尤其全 0）的 trailer
 * 会把扇区锁成不可写，之后连 KeyA 都改不回来 —— 卡就废了那一个扇区。
 */
export const DEFAULT_ACCESS_HEX = 'FF078069'

/**
 * 访问位本身是否自洽 —— 直接照搬 PM3 的 mfValidateAccessConditions()
 * （client/src/mifare/mifare4.c）。
 *
 * trailer 的第 6/7/8 字节是 C1C2C3 和它们的反码：
 *   byte6 = (~C2 << 4) | ~C1
 *   byte7 = (C1 << 4)   | ~C3
 *   byte8 = (C3 << 4)   | C2
 * 每一对 n 与 d 必须满足 n == (d ^ 0xF)。
 */
export function isValidAccessConditions(ac: Uint8Array): boolean {
  if (ac.length < 3) return false
  const nd1 = ac[0] & 0x0f
  const nd2 = (ac[0] >> 4) & 0x0f
  const nd3 = ac[1] & 0x0f
  const d1 = (ac[1] >> 4) & 0x0f
  const d2 = ac[2] & 0x0f
  const d3 = (ac[2] >> 4) & 0x0f
  return nd1 === (d1 ^ 0x0f) && nd2 === (d2 ^ 0x0f) && nd3 === (d3 ^ 0x0f)
}

/**
 * 哪些块会被写成「严格只读」—— 照搬 PM3 的 mfReadOnlyAccessConditions()。
 *
 * `blockIdx` 是**扇区内**序号（0..15）。只读条件：数据块 cond 为 2/5，
 * trailer（index 3 或 15）为 2/6/7。写进这种访问位之后，这一块再也改不回来
 * （Gen1a 魔术卡还能走后门重写，普通卡不行）。
 */
export function strictReadOnlyBlocks(ac: Uint8Array): number[] {
  const out: number[] = []
  if (ac.length < 3) return out
  for (let blockIdx = 0; blockIdx < 16; blockIdx++) {
    const d1 = ((ac[1] >> 4) & 0x0f) >> blockIdx
    const d2 = (ac[2] & 0x0f) >> blockIdx
    const d3 = ((ac[2] >> 4) & 0x0f) >> blockIdx
    const cond = ((d1 & 1) << 2) | ((d2 & 1) << 1) | (d3 & 1)
    if (blockIdx === 3) {
      if (cond === 2 || cond === 6 || cond === 7) out.push(blockIdx)
    } else if (cond === 2 || cond === 5) {
      out.push(blockIdx)
    }
  }
  return out
}

/** trailer 是不是整块全 0（说明这个扇区根本没读出来，写下去只会毁卡） */
export function isBlankTrailer(trailerHex: string): boolean {
  return /^0+$/.test(trailerHex)
}

/**
 * 把一段 trailer 的访问位修成合法值；访问位非法时替换为出厂默认。
 *
 * 返回新的 hex（大写），以及是否替换过。
 */
export function sanitizeTrailerAccess(trailerHex: string): { hex: string; replaced: boolean } {
  if (trailerHex.length < 20) return { hex: trailerHex.toUpperCase(), replaced: false }
  const head = trailerHex.slice(0, 12)
  const acHex = trailerHex.slice(12, 20)
  const tail = trailerHex.slice(20)
  const ac = new Uint8Array(3)
  for (let i = 0; i < 3; i++) ac[i] = parseInt(acHex.slice(i * 2, i * 2 + 2), 16)
  if (isValidAccessConditions(ac)) return { hex: trailerHex.toUpperCase(), replaced: false }
  return { hex: (head + DEFAULT_ACCESS_HEX + tail).toUpperCase(), replaced: true }
}

