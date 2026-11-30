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

function NavItem({ to, icon: Icon, label }: { to: string; icon: typeof Bluetooth; label: string }) {
  return (
    <NavLink
      to={to}
      end={to === '/'}
      className={({ isActive }) =>
        `flex flex-col items-center gap-0.5 py-1.5 px-2 rounded-lg transition-all text-[10px] sm:text-xs sm:gap-1 sm:w-14 sm:py-2 ${
          isActive
            ? 'bg-[var(--primary)]/10 text-[var(--primary)]'
            : 'text-[var(--text-muted)] hover:text-[var(--text-dim)] hover:bg-[var(--bg-elevated)]'
        }`
      }
    >
      <Icon size={18} className="sm:w-5 sm:h-5" />
      <span>{label}</span>
    </NavLink>
  )
}

export function Layout() {
  return (
    <div className="flex flex-col sm:flex-row h-[100dvh] overflow-hidden">
      {/* Desktop sidebar */}
      <nav className="hidden sm:flex w-[72px] flex-shrink-0 flex-col items-center py-4 gap-1 bg-[var(--bg-surface)] border-r border-[var(--border)]">
        <div className="mb-4 p-2">
          <Nfc size={28} className="text-[var(--primary)]" />
        </div>
        {navItems.map((item) => (
          <NavItem key={item.to} {...item} />
        ))}
      </nav>

      {/* Main area */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Top bar */}
        <header className="h-11 sm:h-12 flex-shrink-0 flex items-center justify-between px-4 sm:px-6 border-b border-[var(--border)] bg-[var(--bg-surface)]/80 backdrop-blur-sm">
          <span className="text-xs sm:text-sm font-semibold text-[var(--text-dim)] tracking-wider uppercase">
            NikolaT · RE
          </span>
          <DeviceStatus />
        </header>

        {/* Content */}
        <main className="flex-1 overflow-auto p-4 sm:p-6 pb-20 sm:pb-6">
          <Outlet />
        </main>
      </div>

      {/* Mobile bottom tab bar */}
      <nav className="sm:hidden flex-shrink-0 flex items-center justify-around px-1 py-1 bg-[var(--bg-surface)]/95 backdrop-blur-md border-t border-[var(--border)] safe-bottom">
        {navItems.map((item) => (
          <NavItem key={item.to} {...item} />
        ))}
      </nav>
    </div>
  )
}
