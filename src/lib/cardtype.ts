/**
 * 卡型判定。
 *
 * 判定顺序和判据直接照搬小程序 A() 那条链（app-service.js 405200 附近），
 * 因为这就是设备固件期望的探测顺序，自己另发明一套只会得到互相矛盾的结论：
 *
 *   0x58 容量  →  0x55 Gen1A  →  (fw≥1.3) 0x72 GDM  →  (fw≥1.9) 0x83 RF08S
 *                            →  0x38 测 nonce 类型（0=weak / 36=static / 37=hard）
 *
 * 注意最后一个才是「普通 M1 / StaticNested / HardNested」的区分依据 —— 它是
 * 设备在不认证的情况下对卡片 PRNG 行为的探测，不是靠猜。
 */

export const CardProfile = {
  GEN1A: 'gen1a',
  GDM: 'gdm',
  RF08S: 'rf08s',
  WEAK: 'weak',
  STATIC: 'static',
  HARD: 'hard',
  MAYBE: 'maybe',
  UNKNOWN: 'unknown',
} as const

export type CardProfile = (typeof CardProfile)[keyof typeof CardProfile]

/** 显示名照抄小程序，免得同一张卡两边叫法不同 */
export const CARD_PROFILE_LABEL: Record<CardProfile, string> = {
  gen1a: 'Gen1A 后门卡',
  gdm: 'GDM 滚动码',
  rf08s: '三代无漏洞',
  weak: '普通M1',
  static: 'StaticNested',
  hard: 'HardNested',
  maybe: '可能是M1卡',
  unknown: '未知',
}

export interface CardIdentification {
  profile: CardProfile
  label: string
  /** 0x58 拿到的最大块号，拿不到为 null */
  maxBlock: number | null
  /** 探测过程（每步的状态），排查时有用 */
  trace: string[]
}

/** 这张卡能不能不靠密钥直接读 */
export function isKeyless(p: CardProfile): boolean {
  return p === CardProfile.GEN1A || p === CardProfile.GDM
}
