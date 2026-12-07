import { useState } from 'react'

/** What the dashboard shows: the whole portfolio, or only the investment portfolio. */
export const DASHBOARD_SCOPES = ['all', 'invest'] as const
export type DashboardScope = (typeof DASHBOARD_SCOPES)[number]

export const SCOPE_LABEL: Record<DashboardScope, string> = { all: 'All portfolio', invest: 'Invest portfolio' }

const STORAGE_KEY = 'wallet.dashboardScope'

export function loadScope(): DashboardScope {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY)
    return DASHBOARD_SCOPES.find((s) => s === v) ?? 'all'
  } catch {
    return 'all' // storage blocked or unavailable
  }
}

export function saveScope(scope: DashboardScope): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, scope)
  } catch {
    // The choice just is not remembered.
  }
}

/** The remembered dashboard scope (the whole portfolio by default). */
export function useDashboardScope(): [DashboardScope, (s: DashboardScope) => void] {
  const [scope, setScope] = useState<DashboardScope>(() => loadScope())
  return [
    scope,
    (next) => {
      saveScope(next)
      setScope(next)
    },
  ]
}
