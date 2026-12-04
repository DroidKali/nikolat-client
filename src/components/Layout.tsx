import { NavLink, Outlet } from 'react-router-dom'
import { Bluetooth, BookOpen, Key, PenTool, Settings, Wallet, Nfc } from 'lucide-react'
import { DeviceStatus } from './DeviceStatus'

const navItems = [
  { to: '/', icon: Bluetooth, label: '设备' },
  { to: '/read', icon: BookOpen, label: '读卡' },
  { to: '/write', icon: PenTool, label: '写卡' },
  { to: '/keys', icon: Key, label: '破解' },
  { to: '/wallet', icon: Wallet, label: '卡包' },
  { to: '/settings', icon: Settings, label: '设置' },
]

function NavItem({ to, icon: Icon, label }: { to: string; icon: typeof Bluetooth; label: string }) {
  return (
    <NavLink
      to={to}
      end={to === '/'}
      className={({ isActive }) =>
        `relative flex flex-col items-center justify-center gap-1 py-1.5 text-[12px] transition-colors sm:h-16 sm:w-16 ${
          isActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)] hover:text-[var(--text-dim)]'
        }`
      }
    >
      {({ isActive }) => (
        <>
          <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
          <span className="leading-none">{label}</span>
          {isActive && (
            <span
              aria-hidden="true"
              className="absolute left-0 top-1/2 hidden h-6 w-[2px] -translate-y-1/2 bg-[var(--accent)] sm:block"
            />
          )}
        </>
      )}
    </NavLink>
  )
}

export function Layout() {
  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden sm:flex-row">
      {/* 桌面侧栏：靠发丝线和留白分隔，不用填充色块 */}
      <nav className="hidden w-[68px] flex-shrink-0 flex-col items-center gap-0.5 border-r border-[var(--border)] bg-[var(--bg-surface)] py-4 sm:flex">
        <Nfc size={20} strokeWidth={1.75} className="mb-5 text-[var(--text-dim)]" aria-hidden="true" />
        {navItems.map((item) => (
          <NavItem key={item.to} {...item} />
        ))}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* 顶栏：不透明 + 1px 发丝线。不做毛玻璃、不做半透明 */}
        <header className="flex h-12 flex-shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg-surface)] px-4 sm:px-6">
          <span className="text-[13px] font-medium text-[var(--text-dim)]">
            NikolaT
            <span className="mx-1.5 text-[var(--text-muted)]">/</span>
            <span className="text-[var(--text-muted)]">RE</span>
          </span>
          <DeviceStatus />
        </header>

        <main className="flex-1 overflow-auto p-4 pb-[calc(4.25rem+env(safe-area-inset-bottom))] sm:p-6 sm:pb-6">
          <Outlet />
        </main>
      </div>

      {/* 手机底部标签栏：同样的发丝线，当前项用左侧 2px 短线标记 */}
      <nav className="safe-bottom flex flex-shrink-0 items-stretch justify-around border-t border-[var(--border)] bg-[var(--bg-surface)] px-1 sm:hidden">
        {navItems.map((item) => (
          <NavItem key={item.to} {...item} />
        ))}
      </nav>
    </div>
  )
}
