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
