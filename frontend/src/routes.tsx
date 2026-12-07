import { lazy } from 'react'
import { Navigate, type RouteObject } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'

// One chunk per screen so the charting library only loads where it is used.
const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })))
const HistoryPage = lazy(() => import('@/pages/HistoryPage').then((m) => ({ default: m.HistoryPage })))
const CheckInPage = lazy(() => import('@/pages/CheckInPage').then((m) => ({ default: m.CheckInPage })))
const PlanPage = lazy(() => import('@/pages/PlanPage').then((m) => ({ default: m.PlanPage })))
const SettingsPage = lazy(() => import('@/pages/PlaceholderPages').then((m) => ({ default: m.SettingsPage })))


/** The route table, separate from the browser router so tests can mount it in a memory router. */
export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: 'check-in', element: <CheckInPage /> },
      // The Positions screen is gone: positions are edited, archived and restored in the check-in balances.
      { path: 'positions', element: <Navigate to="/check-in" replace /> },
      { path: 'history/:id?', element: <HistoryPage /> },
      { path: 'plan', element: <PlanPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: '*', element: <p>Page not found.</p> },
    ],
  },
]
