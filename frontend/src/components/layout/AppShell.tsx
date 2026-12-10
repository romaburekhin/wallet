import { Suspense } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { ClipboardCheck, History, LayoutDashboard, Settings, Target } from 'lucide-react'
import { cn } from '@/lib/utils'
import { USE_MOCKS } from '@/api/hooks'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { DemoBanner } from './DemoBanner'
import { ModeToggle } from './ThemeControls'

const NAV = [
  { to: '/', label: 'Dashboard', Icon: LayoutDashboard, end: true },
  { to: '/check-in', label: 'Check-in', Icon: ClipboardCheck },
  { to: '/history', label: 'History', Icon: History },
  { to: '/plan', label: 'Plan vs actual', Icon: Target },
  { to: '/settings', label: 'Settings', Icon: Settings },
]

function navClass({ isActive }: { isActive: boolean }) {
  return cn(
    'flex items-center gap-2 whitespace-nowrap rounded-[20px] px-3 py-[7px] text-sm text-foreground transition-colors duration-150',
    isActive ? 'border border-(--pill-border) bg-card' : 'border border-transparent hover:bg-muted',
  )
}

function DemoMarker({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'rounded-[min(var(--radius),0.5rem)] border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground',
        className,
      )}
    >
      Demo data
    </span>
  )
}

export function AppShell() {
  const { pathname } = useLocation()
  return (
    <div className="min-h-screen md:flex">
      <aside className="flex flex-col gap-4 border-b border-border p-3 md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:gap-6 md:border-r-0 md:border-b-0 md:px-4 md:py-5">
        <div className="flex items-center justify-between md:block">
          <div className="flex items-center gap-3">
            <div className="font-display text-xl font-semibold tracking-tight md:pl-1">Wallet</div>
            {USE_MOCKS && <DemoMarker className="md:hidden" />}
          </div>
          <div className="md:hidden">
            <ModeToggle />
          </div>
        </div>
        <nav aria-label="Sections" className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
          {NAV.map(({ to, label, Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={navClass}>
              <Icon className="size-4 shrink-0" aria-hidden />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto hidden flex-col gap-3 md:flex">
          <ModeToggle className="self-start" />
          {USE_MOCKS && <DemoMarker className="self-start" />}
        </div>
      </aside>
      <main tabIndex={-1} className="min-w-0 flex-1 outline-none p-4 md:p-8 lg:p-10">
        <DemoBanner />
        <ErrorBoundary key={pathname}>
          <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  )
}
