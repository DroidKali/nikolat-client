/**
 * 本地设置（localStorage）。
 *
 * 之前设置页的所有状态都是 `useState`，刷新即丢；密钥字典更糟 —— 攻击页
 * 直接 `import { DEFAULT_KEYS }`，所以就算不刷新，加进去的密钥也从来没被
 * 用上过。这里把它变成唯一来源。
 */
import { DEFAULT_KEYS } from './types'

const STORAGE_KEY = 'nikolat.settings.v1'

export interface AppSettings {
  /** fchk 用的密钥字典 */
  keyDict: string[]
  /** 连接后自动扫描标签 */
  autoRead: boolean
  /** 操作结果提示音 */
  soundEnabled: boolean
  /** fchk 时把卡包里历史读到的密钥也一起试 */
  historyKeys: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  keyDict: [...DEFAULT_KEYS],
  autoRead: true,
  soundEnabled: true,
  historyKeys: true,
}

const KEY_RE = /^[0-9a-f]{12}$/

/** 只保留合法的 12 位十六进制，去重保序 */
function normalizeKeys(input: unknown): string[] {
  if (!Array.isArray(input)) return [...DEFAULT_KEYS]
  const out: string[] = []
  for (const raw of input) {
    if (typeof raw !== 'string') continue
    const k = raw.trim().toLowerCase()
    if (!KEY_RE.test(k) || out.includes(k)) continue
    out.push(k)
  }
  return out
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS, keyDict: [...DEFAULT_KEYS] }
    const parsed = JSON.parse(raw) as Partial<AppSettings>
    return {
      keyDict: normalizeKeys(parsed.keyDict),
      // 布尔值缺失时用默认值；显式 false 才关掉
      autoRead: parsed.autoRead !== false,
      soundEnabled: parsed.soundEnabled !== false,
      historyKeys: parsed.historyKeys !== false,
    }
  } catch {
    return { ...DEFAULT_SETTINGS, keyDict: [...DEFAULT_KEYS] }
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next: AppSettings = { ...loadSettings(), ...patch }
  if (patch.keyDict !== undefined) next.keyDict = normalizeKeys(patch.keyDict)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 隐私模式/配额满：设置存不下不该让页面崩
  }
  return next
}

/** 恢复出厂字典（自定义的全丢，这是按钮上写的意思） */
export function resetKeyDict(): string[] {
  return saveSettings({ keyDict: [...DEFAULT_KEYS] }).keyDict
}

/** 合法密钥判断，UI 和攻击页共用一套规则 */
export function isHexKey(v: string): boolean {
  return KEY_RE.test(v.trim().toLowerCase())
}
