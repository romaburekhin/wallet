import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { DashboardPage } from './DashboardPage'

// The share chart is a probe that records the data it is given (no SVG in jsdom anyway).
type Data = { date: string; value: number }[]
const probe = vi.hoisted(() => ({ data: null as null | Data }))
vi.mock('@/components/charts/charts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/charts/charts')>()),
  ShareChart: (props: { data: Data }) => {
    probe.data = props.data
    return <div data-testid="share-chart" />
  },
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
  window.localStorage.clear()
  probe.data = null
})

function renderDashboard(scope: 'invest' | 'all' = 'invest') {
  window.localStorage.setItem('wallet.dashboardScope', scope)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const switcher = () => screen.getByRole('group', { name: 'Invest chart' })
const LABEL: Record<string, string> = { 'Invest portfolio': 'Invest portfolio value chart', 'Share of net worth': 'Share of net worth chart' }
const pick = (name: string) => fireEvent.click(within(switcher()).getByRole('button', { name: LABEL[name] }))
const pressed = (name: string) => within(switcher()).getByRole('button', { name: LABEL[name] }).getAttribute('aria-pressed')
const hero = () => screen.getByRole('table', { name: 'Invest portfolio change' }).closest('div[class*="flex-col"]')!.parentElement!
const KEY = 'wallet.investHeroChart'

describe('Share of net worth in the Invest hero', () => {
  it('shows the invest value chart by default, with the switcher', async () => {
    renderDashboard()
    await screen.findByRole('img', { name: 'Invest portfolio over time' })
    expect(pressed('Invest portfolio')).toBe('true')
    expect(pressed('Share of net worth')).toBe('false')
    expect(screen.queryByTestId('share-chart')).toBeNull()
  })

  it('toggles to the share chart inside the hero, one point per invest point, oldest first, up to the latest date', async () => {
    renderDashboard()
    await screen.findByRole('table', { name: 'Invest portfolio change' })
    pick('Share of net worth')
    const chart = await screen.findByTestId('share-chart')
    expect(hero().contains(chart)).toBe(true)
    expect(screen.queryByRole('img', { name: 'Invest portfolio over time' })).toBeNull()
    expect(pressed('Share of net worth')).toBe('true')
    const dates = probe.data!.map((p) => p.date)
    expect([...dates].sort()).toEqual(dates)
    expect(new Set(dates).size).toBe(dates.length)
    expect(probe.data!.every((p) => p.value > 0 && p.value < 100)).toBe(true)
    expect(dates[0] < '2026-04-01').toBe(true)
    pick('Invest portfolio')
    await screen.findByRole('img', { name: 'Invest portfolio over time' })
    expect(screen.queryByTestId('share-chart')).toBeNull()
  })

  it('leaves out invest points after the latest snapshot date', async () => {
    const points = await mockApi.historyInvestPortfolio()
    const list = await mockApi.snapshots()
    const latest = list.filter((x) => x.status === 'final').map((x) => x.date).sort().pop()!
    const future = { ...points[points.length - 1], date: '2026-12-31' }
    expect(future.date > latest).toBe(true)
    vi.spyOn(mockApi, 'historyInvestPortfolio').mockResolvedValue([...points, future])
    renderDashboard()
    await screen.findByRole('table', { name: 'Invest portfolio change' })
    pick('Share of net worth')
    await screen.findByTestId('share-chart')
    expect(probe.data!.some((p) => p.date === future.date)).toBe(false)
    expect(probe.data!.every((p) => p.date <= latest)).toBe(true)
  })

  it('falls back to the value chart when the saved choice is garbage', async () => {
    window.localStorage.setItem(KEY, 'garbage')
    renderDashboard()
    await screen.findByRole('img', { name: 'Invest portfolio over time' })
    expect(pressed('Invest portfolio')).toBe('true')
    expect(screen.queryByTestId('share-chart')).toBeNull()
  })

  it('remembers the choice', async () => {
    renderDashboard()
    await screen.findByRole('table', { name: 'Invest portfolio change' })
    pick('Share of net worth')
    expect(window.localStorage.getItem(KEY)).toBe('share')
    cleanup()
    renderDashboard()
    await screen.findByTestId('share-chart')
    expect(pressed('Share of net worth')).toBe('true')
  })

  it('keeps the hero numbers the same when switching', async () => {
    renderDashboard()
    const table = await screen.findByRole('table', { name: 'Invest portfolio change' })
    const before = hero().textContent!.replace(/Invest portfolioShare of net worth/, '')
    const text = table.textContent
    pick('Share of net worth')
    await screen.findByTestId('share-chart')
    expect(screen.getByRole('table', { name: 'Invest portfolio change' }).textContent).toBe(text)
    expect(screen.getByText(/of net worth/, { selector: 'p, span, div' })).toBeTruthy()
    expect(hero().textContent!.replace(/Invest portfolioShare of net worth/, '')).toBe(before)
  })

  it('has no separate card', async () => {
    renderDashboard()
    await screen.findByRole('table', { name: 'Invest portfolio change' })
    expect(screen.queryByRole('heading', { level: 2, name: 'Share of net worth' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Share period' })).toBeNull()
  })

  it('is the same under USD', async () => {
    renderDashboard()
    await screen.findByRole('table', { name: 'Invest portfolio change' })
    pick('Share of net worth')
    await screen.findByTestId('share-chart')
    const rub = probe.data
    fireEvent.click(within(screen.getByRole('group', { name: 'Display currency' })).getByRole('button', { name: 'USD' }))
    await waitFor(() => expect(screen.getByRole('table', { name: 'Invest portfolio change' }).textContent).toContain('$'))
    expect(probe.data).toEqual(rub)
  })

  it('hides the switcher with fewer than two share points, even if share was chosen', async () => {
    window.localStorage.setItem(KEY, 'share')
    const points = await mockApi.historyInvestPortfolio()
    vi.spyOn(mockApi, 'historyInvestPortfolio').mockResolvedValue(points.slice(-1))
    renderDashboard()
    await screen.findByRole('table', { name: 'Invest portfolio change' })
    expect(screen.queryByRole('group', { name: 'Invest chart' })).toBeNull()
    expect(screen.queryByTestId('share-chart')).toBeNull()
    expect(screen.getByRole('img', { name: 'Invest portfolio over time' })).toBeTruthy()
  })

  it('is not in All portfolio mode', async () => {
    renderDashboard('all')
    await screen.findByText('Changes by asset class')
    expect(screen.queryByRole('group', { name: 'Invest chart' })).toBeNull()
    expect(probe.data).toBeNull()
  })
})
