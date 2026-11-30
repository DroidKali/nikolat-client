import { openDB, type IDBPDatabase } from 'idb'
import type { CardDump, KeyMap } from '@/lib/types'
import { bytes2hex, hex2bytes } from '@/lib/hex'
import { blocksInSector } from '@/lib/protocol/mifare'

const DB_NAME = 'nikola-re'
const DB_VERSION = 1
const STORE_CARDS = 'cards'

let dbInstance: IDBPDatabase | null = null

async function getDb(): Promise<IDBPDatabase> {
  if (dbInstance) return dbInstance
  dbInstance = await openDB(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_CARDS)) {
        const store = db.createObjectStore(STORE_CARDS, { keyPath: 'id' })
        store.createIndex('uid', 'uid', { unique: false })
        store.createIndex('folder', 'folder', { unique: false })
        store.createIndex('updatedAt', 'updatedAt', { unique: false })
      }
    },
  })
  return dbInstance
}

export class CardWallet {
  async save(dump: CardDump): Promise<void> {
    const db = await getDb()
    dump.updatedAt = Date.now()
    await db.put(STORE_CARDS, dump)
  }

  async get(id: string): Promise<CardDump | undefined> {
    const db = await getDb()
    return db.get(STORE_CARDS, id)
  }

  async getAll(): Promise<CardDump[]> {
    const db = await getDb()
    const all = await db.getAll(STORE_CARDS)
    return all.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async getByFolder(folder: string): Promise<CardDump[]> {
    const db = await getDb()
    return db.getAllFromIndex(STORE_CARDS, 'folder', folder)
  }

  async delete(id: string): Promise<void> {
    const db = await getDb()
    await db.delete(STORE_CARDS, id)
  }

  async exportBin(dump: CardDump): Promise<Blob> {
    const blocks: Uint8Array[] = []
    for (let s = 0; s < dump.sectorCount; s++) {
      const nBlocks = blocksInSector(s)
      const sectorData = dump.data[s] ?? []
      for (let b = 0; b < nBlocks; b++) {
        const hex = sectorData[b] ?? '00'.repeat(16)
        blocks.push(hex2bytes(hex))
      }
    }
    const totalLen = blocks.reduce((sum, b) => sum + b.length, 0)
    const buffer = new Uint8Array(totalLen)
    let offset = 0
    for (const block of blocks) {
      buffer.set(block, offset)
      offset += block.length
    }
    return new Blob([buffer], { type: 'application/octet-stream' })
  }

  async exportEml(dump: CardDump): Promise<Blob> {
    const lines: string[] = []
    for (let s = 0; s < dump.sectorCount; s++) {
      const nBlocks = blocksInSector(s)
      const sectorData = dump.data[s] ?? []
      for (let b = 0; b < nBlocks; b++) {
        lines.push(sectorData[b] ?? '00'.repeat(16))
      }
    }
    return new Blob([lines.join('\n')], { type: 'text/plain' })
  }

  async exportJson(dump: CardDump): Promise<Blob> {
    const json = JSON.stringify(dump, null, 2)
    return new Blob([json], { type: 'application/json' })
  }

  async exportDump(id: string, format: 'bin' | 'json' | 'eml'): Promise<Blob> {
    const dump = await this.get(id)
    if (!dump) throw new Error(`Dump ${id} not found`)
    switch (format) {
      case 'bin': return this.exportBin(dump)
      case 'eml': return this.exportEml(dump)
      case 'json': return this.exportJson(dump)
    }
  }

  async importDump(file: File): Promise<CardDump> {
    const name = file.name.replace(/\.[^.]+$/, '')
    const ext = file.name.split('.').pop()?.toLowerCase()

    if (ext === 'json') return this.importJson(file, name)
    if (ext === 'eml') return this.importEml(file, name)
    return this.importBin(file, name)
  }

  private async importJson(file: File, name: string): Promise<CardDump> {
    const text = await file.text()
    const parsed = JSON.parse(text) as CardDump
    parsed.id = crypto.randomUUID()
    parsed.name = name
    parsed.createdAt = Date.now()
    parsed.updatedAt = Date.now()
    await this.save(parsed)
    return parsed
  }

  private async importBin(file: File, name: string): Promise<CardDump> {
    const buffer = await file.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    const totalBlocks = Math.floor(bytes.length / 16)
    const sectorCount = totalBlocks <= 64 ? Math.floor(totalBlocks / 4) : 40

    const data: string[][] = []
    const keys: KeyMap = {}
    let blockIndex = 0

    for (let s = 0; s < sectorCount; s++) {
      const nBlocks = blocksInSector(s)
      data[s] = []
      for (let b = 0; b < nBlocks; b++) {
        const offset = blockIndex * 16
        if (offset + 16 <= bytes.length) {
          data[s][b] = bytes2hex(bytes, offset, 16)
        } else {
          data[s][b] = '00'.repeat(16)
        }
        blockIndex++
      }
      const trailerHex = data[s][nBlocks - 1]
      keys[s] = {
        keyA: trailerHex.substring(0, 12),
        keyB: trailerHex.substring(20, 32),
      }
    }

    const uid = data[0]?.[0]?.substring(0, 8) ?? '00000000'

    const dump: CardDump = {
      id: crypto.randomUUID(),
      name,
      uid,
      tagType: sectorCount > 16 ? 2 : 1,
      sectorCount,
      keys,
      data,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    await this.save(dump)
    return dump
  }

  private async importEml(file: File, name: string): Promise<CardDump> {
    const text = await file.text()
    const lines = text.trim().split('\n').map((l) => l.trim()).filter(Boolean)
    const totalBlocks = lines.length
    const sectorCount = totalBlocks <= 64 ? Math.floor(totalBlocks / 4) : 40

    const data: string[][] = []
    const keys: KeyMap = {}
    let lineIdx = 0

    for (let s = 0; s < sectorCount; s++) {
      const nBlocks = blocksInSector(s)
      data[s] = []
      for (let b = 0; b < nBlocks; b++) {
        data[s][b] = (lines[lineIdx] ?? '00'.repeat(16)).toUpperCase()
        lineIdx++
      }
      const trailerHex = data[s][nBlocks - 1]
      keys[s] = {
        keyA: trailerHex.substring(0, 12),
        keyB: trailerHex.substring(20, 32),
      }
    }

    const uid = data[0]?.[0]?.substring(0, 8) ?? '00000000'

    const dump: CardDump = {
      id: crypto.randomUUID(),
      name,
      uid,
      tagType: sectorCount > 16 ? 2 : 1,
      sectorCount,
      keys,
      data,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    await this.save(dump)
    return dump
  }
}

export const wallet = new CardWallet()
