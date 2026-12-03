/**
 * fchk 用的完整密钥字典。
 *
 * 之前每个页面各自 `import { DEFAULT_KEYS }` —— 设置页改的字典对它们完全
 * 没有影响。这个函数是唯一的组装点：设置里的列表 + （可选）卡包历史密钥。
 */
import { isHexKey, loadSettings } from './settings'
import { wallet } from './wallet/store'

export interface KeyDict {
  dict: string[]
  /** 设置里配了多少把 */
  fromSettings: number
  /** 从卡包里补了多少把 */
  fromHistory: number
  /** 用户有没有打开「使用历史密钥」 */
  historyEnabled: boolean
}

export async function buildKeyDict(): Promise<KeyDict> {
  const cfg = loadSettings()
  const dict = [...cfg.keyDict]
  let fromHistory = 0

  if (cfg.historyKeys) {
    try {
      const dumps = await wallet.getAll()
      for (const d of dumps) {
        for (const sk of Object.values(d.keys ?? {})) {
          for (const k of [sk?.keyA, sk?.keyB]) {
            if (typeof k !== 'string') continue
            const v = k.trim().toLowerCase()
            if (!isHexKey(v) || dict.includes(v)) continue
            dict.push(v)
            fromHistory++
          }
        }
      }
    } catch {
      // 卡包打不开不影响默认字典
    }
  }

  return {
    dict,
    fromSettings: cfg.keyDict.length,
    fromHistory,
    historyEnabled: cfg.historyKeys,
  }
}
