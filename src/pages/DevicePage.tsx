import { Bluetooth, BluetoothOff, AlertTriangle, Loader2, Nfc } from 'lucide-react'
import { BleConnection } from '@/lib/ble/connection'
import { useDevice } from '@/lib/hooks/useDevice'
import { TagType } from '@/lib/types'

const webBluetoothSupported = BleConnection.isSupported()

const tagTypeNames: Record<TagType, string> = {
  [TagType.UNKNOWN]: 'Unknown',
  [TagType.MF1_1K]: 'MIFARE Classic 1K',
  [TagType.MF1_4K]: 'MIFARE Classic 4K',
  [TagType.MF1_MINI]: 'MIFARE Mini',
  [TagType.NTAG]: 'NTAG',
  [TagType.EM410X]: 'EM4100',
}

export function DevicePage() {
  const { connected, connecting, connect, disconnect, tagInfo, firmwareVersion, deviceName, device, error, scanTag } = useDevice()

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {!webBluetoothSupported && (
        <div className="flex items-center gap-3 p-4 rounded-lg bg-[var(--error)]/10 border border-[var(--error)]/30">
          <AlertTriangle size={18} className="text-[var(--error)] flex-shrink-0" />
          <span className="text-sm text-[var(--error)]">Web Bluetooth not supported. Use Chrome/Edge on desktop.</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-3 p-4 rounded-lg bg-[var(--error)]/10 border border-[var(--error)]/30">
          <AlertTriangle size={18} className="text-[var(--error)] flex-shrink-0" />
          <span className="text-sm text-[var(--error)]">{error}</span>
        </div>
      )}

      {/* Connected device */}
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
                  <span>{device?.deviceType ?? 'unknown'}</span>
                  {firmwareVersion && <span>v{firmwareVersion}</span>}
                  {device?.serial && <span>SN: {device.serial.substring(0, 8)}...</span>}
                </div>
              </div>
            </div>
            <button
              onClick={() => { disconnect() }}
              className="px-3 py-1.5 text-xs rounded-lg bg-[var(--error)]/10 text-[var(--error)] border border-[var(--error)]/30 hover:bg-[var(--error)]/20 transition-colors"
            >
              Disconnect
            </button>
          </div>
        </div>
      )}

      {/* Tag info */}
      {connected && tagInfo && (
        <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)]">
          <div className="flex items-center gap-2 mb-3">
            <Nfc size={16} className="text-[var(--accent)]" />
            <span className="text-sm font-semibold">Tag Detected</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {[
              { label: 'UID', value: tagInfo.uid },
              { label: 'ATQA', value: tagInfo.atqa },
              { label: 'SAK', value: tagInfo.sak },
              { label: 'Type', value: tagTypeNames[tagInfo.tagType] },
              { label: 'Sectors', value: tagInfo.sectorCount.toString() },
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
            <span className="text-sm text-[var(--text-muted)]">No tag detected</span>
            <button
              onClick={() => { scanTag() }}
              className="px-3 py-1.5 text-xs rounded-lg bg-[var(--accent)]/10 text-[var(--accent)] border border-[var(--accent)]/30 hover:bg-[var(--accent)]/20 transition-colors"
            >
              Scan Tag
            </button>
          </div>
        </div>
      )}

      {/* Connect button */}
      {!connected && (
        <button
          onClick={() => { connect().catch(() => {}) }}
          disabled={connecting || !webBluetoothSupported}
          className="w-full py-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] hover:border-[var(--primary)]/50 hover:bg-[var(--bg-elevated)] transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-50"
        >
          {connecting ? (
            <>
              <Loader2 size={16} className="text-[var(--primary)] animate-spin" />
              <span className="text-[var(--primary)]">Connecting...</span>
            </>
          ) : (
            <>
              <Bluetooth size={16} className="text-[var(--text-dim)]" />
              <span className="text-[var(--text-dim)]">Connect Device</span>
            </>
          )}
        </button>
      )}

      {!connected && !connecting && (
        <div className="flex flex-col items-center py-10 sm:py-16 text-[var(--text-muted)]">
          <BluetoothOff size={48} strokeWidth={1} />
          <span className="mt-4 text-sm">Connect a NikolaT device via Bluetooth</span>
        </div>
      )}
    </div>
  )
}
