import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { DEFAULT_KEYS } from '@/lib/types'
import { getEngine, setEngine, type CryptoEngine } from '@/lib/crypto/wasm-loader'

export function SettingsPage() {
  const [keys, setKeys] = useState<string[]>([...DEFAULT_KEYS])
  const [newKey, setNewKey] = useState('')
  const [autoRead, setAutoRead] = useState(true)
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [historyKeys, setHistoryKeys] = useState(true)
  const [engine, setEngineState] = useState<CryptoEngine>(() => getEngine())

  const changeEngine = (e: CryptoEngine) => {
    setEngineState(e)
    setEngine(e)
  }

  const addKey = () => {
    if (/^[0-9a-fA-F]{12}$/.test(newKey) && !keys.includes(newKey.toLowerCase())) {
      setKeys(prev => [...prev, newKey.toLowerCase()])
      setNewKey('')
    }
  }

  const removeKey = (key: string) => {
    setKeys(prev => prev.filter(k => k !== key))
  }

  return (
    <div className="max-w-2xl mx-auto space-y-8">
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-[var(--text-dim)] uppercase tracking-wider">设备</h3>
        <div className="space-y-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] overflow-hidden">
          <label className="flex items-center justify-between p-4 cursor-pointer hover:bg-[var(--bg-elevated)] transition-colors">
            <span className="text-sm">连接后自动读卡</span>
            <input type="checkbox" checked={autoRead} onChange={(e) => setAutoRead(e.target.checked)} className="accent-[var(--primary)]" />
          </label>
          <div className="border-t border-[var(--border)]" />
          <label className="flex items-center justify-between p-4 cursor-pointer hover:bg-[var(--bg-elevated)] transition-colors">
            <span className="text-sm">提示音</span>
            <input type="checkbox" checked={soundEnabled} onChange={(e) => setSoundEnabled(e.target.checked)} className="accent-[var(--primary)]" />
          </label>
          <div className="border-t border-[var(--border)]" />
          <label className="flex items-center justify-between p-4 cursor-pointer hover:bg-[var(--bg-elevated)] transition-colors">
            <span className="text-sm">fchk 时使用历史密钥</span>
            <input type="checkbox" checked={historyKeys} onChange={(e) => setHistoryKeys(e.target.checked)} className="accent-[var(--primary)]" />
          </label>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-[var(--text-dim)] uppercase tracking-wider">加密引擎</h3>
        <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] space-y-3">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm">WASM 实现</span>
            <select
              value={engine}
              onChange={(e) => changeEngine(e.target.value as CryptoEngine)}
              className="px-3 py-1.5 rounded-lg bg-[var(--bg-base)] border border-[var(--border)] text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]/50"
            >
              <option value="auto">auto（C 优先，失败回落 Rust）</option>
              <option value="c">C · Emscripten（功能全）</option>
              <option value="rust">Rust · wasm-bindgen（27KB）</option>
            </select>
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">
            C 版是真正的 crapto1，单线程构建，任何静态托管都能跑；Rust 版零依赖、体积小，
            目前只导出 mfkey32（darkside）和 prng_succ。选中 Rust 时，nested / nonce 距离 /
            hardnested 会明确报错，不会退化成错误结果。
          </p>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">
            darkside / nested / staticnested 都走 C 引擎（darkside 还能回落 Rust）。
            nested 类单组 nonce 只能压到 2<sup>18</sup> 量级候选，要两组以上求交集才唯一 ——
            候选不唯一时不会填入密钥，只会提示还需要更多组。
          </p>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-[var(--text-dim)] uppercase tracking-wider">
          密钥字典 ({keys.length})
        </h3>
        <div className="flex gap-2">
          <input
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder="FFFFFFFFFFFF"
            maxLength={12}
            className="flex-1 px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] text-sm font-mono outline-none focus:border-[var(--primary)]/50 text-[var(--text)] placeholder-[var(--text-muted)]"
            onKeyDown={(e) => e.key === 'Enter' && addKey()}
          />
          <button
            onClick={addKey}
            className="px-3 py-2 rounded-lg bg-[var(--primary)]/10 text-[var(--primary)] border border-[var(--primary)]/30 hover:bg-[var(--primary)]/20 transition-colors"
          >
            <Plus size={16} />
          </button>
        </div>
        <div className="max-h-64 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
          {keys.map((key, i) => (
            <div
              key={key}
              className={`flex items-center justify-between px-3 py-1.5 text-xs font-mono hover:bg-[var(--bg-elevated)] transition-colors group ${
                i > 0 ? 'border-t border-[var(--border)]/50' : ''
              }`}
            >
              <span className="text-[var(--text-dim)]">{key}</span>
              <button
                onClick={() => removeKey(key)}
                className="p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--error)]/10 transition-all"
              >
                <Trash2 size={12} className="text-[var(--error)]/60" />
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-[var(--text-dim)] uppercase tracking-wider">关于</h3>
        <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] text-sm text-[var(--text-muted)] space-y-1">
          <div><span className="text-[var(--text-dim)]">NikolaT RE</span> · Web NFC 工具</div>
          <div>加密: WASM (crapto1, darkside, nested, static nested)</div>
          <div className="text-[var(--error)]/70">hardnested: 未实现（缺 bitflip 表缩减）</div>
          <div>通信: Web Bluetooth API</div>
        </div>
      </section>
    </div>
  )
}
