import { Bluetooth, BluetoothOff, Cpu } from 'lucide-react'
import { useDevice } from '@/lib/hooks/useDevice'

export function DeviceStatus() {
  const { connected, deviceName, firmwareVersion, device } = useDevice()

  if (!connected) {
    return (
      <div className="flex items-center gap-2 px-2 sm:px-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)]">
        <BluetoothOff size={14} className="text-[var(--error)]" />
        <span className="text-xs text-[var(--text-muted)] hidden sm:inline">Disconnected</span>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2 sm:gap-3 px-2 sm:px-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)]">
      <div className="flex items-center gap-1.5">
        <Bluetooth size={14} className="text-[var(--primary)]" />
        <span className="text-xs text-[var(--primary)] font-semibold max-w-[80px] sm:max-w-none truncate">{deviceName}</span>
      </div>
      <div className="hidden sm:flex items-center gap-2">
        <div className="w-px h-4 bg-[var(--border)]" />
        <div className="flex items-center gap-1.5">
          <Cpu size={12} className="text-[var(--text-muted)]" />
          <span className="text-xs text-[var(--text-dim)]">{device?.deviceType ?? 'unknown'}</span>
        </div>
        {firmwareVersion && (
          <>
            <div className="w-px h-4 bg-[var(--border)]" />
            <span className="text-xs text-[var(--text-muted)]">v{firmwareVersion}</span>
          </>
        )}
      </div>
    </div>
  )
}
