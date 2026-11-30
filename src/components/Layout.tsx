import { NavLink, Outlet } from 'react-router-dom'
import { Bluetooth, BookOpen, Key, PenTool, Settings, Wallet, Nfc } from 'lucide-react'
import { DeviceStatus } from './DeviceStatus'

const navItems = [
  { to: '/', icon: Bluetooth, label: 'Device' },
  { to: '/read', icon: BookOpen, label: 'Read' },
  { to: '/write', icon: PenTool, label: 'Write' },
  { to: '/keys', icon: Key, label: 'Keys' },
  { to: '/wallet', icon: Wallet, label: 'Wallet' },
  { to: '/settings', icon: Settings, label: 'Settings' },
]

export function Layout() {
  return (
    <div className="flex h-screen overflow-hidden">
      {/* Sidebar */}
      <nav className="w-[72px] flex-shrink-0 flex flex-col items-center py-4 gap-1 bg-[var(--bg-surface)] border-r border-[var(--border)]">
        <div className="mb-4 p-2">
          <Nfc size={28} className="text-[var(--primary)]" />
        </div>
        {navItems.map(({ to, icon: Icon, label }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
              `flex flex-col items-center gap-1 w-14 py-2 rounded-lg transition-all text-xs ${
                isActive
                  ? 'bg-[var(--primary)]/10 text-[var(--primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-dim)] hover:bg-[var(--bg-elevated)]'
              }`
            }
          >
            <Icon size={20} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      {/* Main area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar */}
        <header className="h-12 flex-shrink-0 flex items-center justify-between px-6 border-b border-[var(--border)] bg-[var(--bg-surface)]/80 backdrop-blur-sm">
          <span className="text-sm font-semibold text-[var(--text-dim)] tracking-wider uppercase">
            NikolaT · RE
          </span>
          <DeviceStatus />
        </header>

        {/* Content */}
        <main className="flex-1 overflow-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
