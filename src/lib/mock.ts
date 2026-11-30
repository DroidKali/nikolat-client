import { TagType, type TagInfo, type KeyMap, type CardDump } from './types'

export const mockTagInfo: TagInfo = {
  uid: 'A1B2C3D4',
  uidHex: 'A1B2C3D4',
  atqa: '0004',
  sak: '08',
  tagType: TagType.MF1_1K,
  sectorCount: 16,
}

function randomHex(len: number): string {
  const chars = '0123456789ABCDEF'
  let s = ''
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * 16)]
  return s
}

export function generateMockDumpData(sectors: number): string[][] {
  const data: string[][] = []
  for (let s = 0; s < sectors; s++) {
    const blocks: string[] = []
    const blocksPerSector = s < 32 ? 4 : 16
    for (let b = 0; b < blocksPerSector; b++) {
      if (s === 0 && b === 0) {
        blocks.push('A1B2C3D4E800040062636465666768')
      } else if (b === blocksPerSector - 1) {
        blocks.push('FFFFFFFFFFFF' + '7F0788' + 'FFFFFFFFFFFF')
      } else {
        blocks.push(randomHex(32))
      }
    }
    data.push(blocks)
  }
  return data
}

export function generateMockKeyMap(sectors: number, filled: number): KeyMap {
  const keys: KeyMap = {}
  for (let i = 0; i < sectors; i++) {
    keys[i] = {
      keyA: i < filled ? 'FFFFFFFFFFFF' : null,
      keyB: i < filled ? 'FFFFFFFFFFFF' : null,
    }
  }
  return keys
}

export const mockDumps: CardDump[] = [
  {
    id: 'dump-001',
    name: 'Office Door',
    uid: 'A1B2C3D4',
    tagType: TagType.MF1_1K,
    sectorCount: 16,
    keys: generateMockKeyMap(16, 16),
    data: generateMockDumpData(16),
    createdAt: Date.now() - 86400000 * 3,
    updatedAt: Date.now() - 86400000,
  },
  {
    id: 'dump-002',
    name: 'Parking Garage',
    uid: 'DEADBEEF',
    tagType: TagType.MF1_1K,
    sectorCount: 16,
    keys: generateMockKeyMap(16, 10),
    data: generateMockDumpData(16),
    createdAt: Date.now() - 86400000 * 7,
    updatedAt: Date.now() - 86400000 * 5,
  },
  {
    id: 'dump-003',
    name: 'Gym Access',
    uid: '12345678',
    tagType: TagType.MF1_4K,
    sectorCount: 40,
    keys: generateMockKeyMap(40, 40),
    data: generateMockDumpData(40),
    createdAt: Date.now() - 86400000 * 14,
    updatedAt: Date.now() - 86400000 * 14,
    folder: 'Work',
  },
]
