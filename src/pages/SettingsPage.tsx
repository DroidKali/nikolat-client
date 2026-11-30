import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { DEFAULT_KEYS } from '@/lib/types'

export function SettingsPage() {
  const [keys, setKeys] = useState<string[]>([...DEFAULT_KEYS])
  const [newKey, setNewKey] = useState('')
  const [autoRead, setAutoRead] = useState(true)
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [historyKeys, setHistoryKeys] = useState(true)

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
          <div>加密: WASM (crapto1, nested, darkside, hardnested)</div>
          <div>通信: Web Bluetooth API</div>
        </div>
      </section>
    </div>
  )
}
