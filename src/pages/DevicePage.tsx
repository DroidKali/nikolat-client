import { useState, useCallback } from 'react'
import { Bluetooth, BluetoothOff, AlertTriangle, Loader2, Nfc, Radio } from 'lucide-react'
import { BleConnection } from '@/lib/ble/connection'
import { useDevice } from '@/lib/hooks/useDevice'
import { TagType } from '@/lib/types'

const webBluetoothSupported = BleConnection.isSupported()

/**
 * iPhone / iPad 上所有浏览器都被强制使用 WebKit，Safari 至今没有 Web Bluetooth，
 * 所以 iOS 上的 Chrome、Edge 也一样打不开设备。原来那句「请使用 Chrome / Edge」
 * 会把人带进死胡同：他装完 Chrome 还是不行，只会以为页面坏了。
 */
const isIOS = (() => {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  // iPadOS 13+ 默认伪装成 macOS，用触摸点数把它认出来
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
})()

const tagTypeNames: Record<TagType, string> = {
  [TagType.UNKNOWN]: '未知',
  [TagType.MF1_1K]: 'MIFARE Classic 1K',
  [TagType.MF1_4K]: 'MIFARE Classic 4K',
  [TagType.MF1_MINI]: 'MIFARE Mini',
  [TagType.NTAG]: 'NTAG',
  [TagType.EM410X]: 'EM4100',
}

export function DevicePage() {
  const { connected, connecting, connect, disconnect, tagInfo, firmwareVersion, deviceName, device, error, scanTag } = useDevice()
  const [lfId, setLfId] = useState<string | null>(null)
  const [lfReading, setLfReading] = useState(false)
  const [lfError, setLfError] = useState<string | null>(null)

  const handleReadLF = useCallback(async () => {
    if (!device?.connected) return
    setLfReading(true)
    setLfError(null)
    setLfId(null)
    try {
      const result = await device.readLF()
      setLfId(result.id)
    } catch (e) {
      setLfError(e instanceof Error ? e.message : 'LF 读取失败')
    } finally {
      setLfReading(false)
    }
  }, [device])

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {!webBluetoothSupported && (
        <div className="flex items-start gap-3 p-4 rounded-lg bg-[var(--error)]/10 border border-[var(--error)]/30">
          <AlertTriangle size={18} className="text-[var(--error)] flex-shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="text-sm text-[var(--error)] font-semibold">
              {isIOS ? 'iPhone / iPad 用不了这个页面' : '这个浏览器没有 Web Bluetooth'}
            </p>
            <p className="text-xs text-[var(--text-dim)] leading-relaxed">
              {isIOS
                ? 'iOS 上所有浏览器都被强制用 Safari 的内核，Chrome、Edge 装上去也一样没有 Web Bluetooth。请改用 Android 手机，或电脑上的 Chrome / Edge。实在要在 iPhone 上用，只能装 Bluefy、WebBLE 这类自带蓝牙栈的浏览器。'
                : '请改用桌面版或 Android 版的 Chrome / Edge。Firefox 和 Safari 都没有实现这个接口。'}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-3 p-4 rounded-lg bg-[var(--error)]/10 border border-[var(--error)]/30">
          <AlertTriangle size={18} className="text-[var(--error)] flex-shrink-0" />
          <span className="text-sm text-[var(--error)]">{error}</span>
        </div>
      )}

      {connected && (
        <div className="p-5 rounded-xl bg-[var(--bg-surface)] border border-[var(--primary)]/30 glow-pulse">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-[var(--primary)]/15 flex items-center justify-center">
                <Bluetooth size={20} className="text-[var(--primary)]" />
              </div>
              <div>
                <div className="text-sm font-semibold text-[var(--primary)]">{deviceName}</div>
                <div className="text-xs text-[var(--text-muted)] mt-0.5 flex items-center gap-3">
                  <span>{device?.deviceType ?? '未知'}</span>
                  {firmwareVersion && <span>v{firmwareVersion}</span>}
                  {device?.serial && <span>SN: {device.serial.substring(0, 8)}...</span>}
                </div>
              </div>
            </div>
            <button type="button"
              onClick={() => { disconnect() }}
              className="px-3 py-1.5 text-xs rounded-lg bg-[var(--error)]/10 text-[var(--error)] border border-[var(--error)]/30 hover:bg-[var(--error)]/20 transition-colors"
            >
              断开
            </button>
          </div>
        </div>
      )}

      {/* HF tag info */}
      {connected && tagInfo && (
        <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)]">
          <div className="flex items-center gap-2 mb-3">
            <Nfc size={16} className="text-[var(--accent)]" />
            <span className="text-sm font-semibold">已检测到标签</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {[
              { label: 'UID', value: tagInfo.uid },
              { label: 'ATQA', value: tagInfo.atqa },
              { label: 'SAK', value: tagInfo.sak },
              { label: '类型', value: tagTypeNames[tagInfo.tagType] },
              { label: '扇区', value: tagInfo.sectorCount.toString() },
            ].map(({ label, value }) => (
              <div key={label}>
                <div className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider">{label}</div>
                <div className="text-sm font-semibold text-[var(--primary)] mt-0.5 font-mono">{value}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {connected && !tagInfo && (
        <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)]">
          <div className="flex items-center justify-between">
            <span className="text-sm text-[var(--text-muted)]">未检测到标签</span>
            <button type="button"
              onClick={() => { scanTag() }}
              className="px-3 py-1.5 text-xs rounded-lg bg-[var(--accent)]/10 text-[var(--accent)] border border-[var(--accent)]/30 hover:bg-[var(--accent)]/20 transition-colors"
            >
              扫描
            </button>
          </div>
        </div>
      )}

      {/* LF section */}
      {connected && (
        <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Radio size={16} className="text-[var(--accent)]" />
              <span className="text-sm font-semibold">低频 (125kHz)</span>
            </div>
            <button type="button"
              onClick={() => { handleReadLF() }}
              disabled={lfReading}
              className="px-3 py-1.5 text-xs rounded-lg bg-[var(--accent)]/10 text-[var(--accent)] border border-[var(--accent)]/30 hover:bg-[var(--accent)]/20 transition-colors disabled:opacity-50"
            >
              {lfReading ? '读取中...' : '读取 ID 卡'}
            </button>
          </div>
          {lfId && (
            <div className="mt-3 p-3 rounded-lg bg-[var(--bg-deep)] border border-[var(--border)]">
              <div className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider">EM4100 ID</div>
              <div className="text-lg font-semibold text-[var(--accent)] mt-1 font-mono tracking-wider">{lfId}</div>
            </div>
          )}
          {lfError && (
            <div className="mt-3 text-xs text-[var(--error)]">{lfError}</div>
          )}
        </div>
      )}

      {!connected && (
        <button type="button"
          onClick={() => { connect().catch(() => {}) }}
          disabled={connecting || !webBluetoothSupported}
          className="w-full py-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] hover:border-[var(--primary)]/50 hover:bg-[var(--bg-elevated)] transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-50"
        >
          {connecting ? (
            <>
              <Loader2 size={16} className="text-[var(--primary)] animate-spin" />
              <span className="text-[var(--primary)]">连接中...</span>
            </>
          ) : (
            <>
              <Bluetooth size={16} className="text-[var(--text-dim)]" />
              <span className="text-[var(--text-dim)]">连接设备</span>
            </>
          )}
        </button>
      )}

      {!connected && !connecting && (
        <div className="flex flex-col items-center py-10 sm:py-16 text-[var(--text-muted)]">
          <BluetoothOff size={48} strokeWidth={1} />
          <span className="mt-4 text-sm">通过蓝牙连接 Nikola MiniCopy 设备</span>
        </div>
      )}
    </div>
  )
}
