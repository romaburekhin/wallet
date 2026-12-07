import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import type { NetWorthPoint } from '@/components/charts/charts'
import { divideDecimal } from '@/lib/money'
import { DashboardPage } from './DashboardPage'

// The hero chart is replaced by a probe that records the data it is given (no SVG in jsdom anyway).
const hero = vi.hoisted(() => ({ props: null as null | { data: NetWorthPoint[]; ccy?: string } }))
vi.mock('@/components/charts/charts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/charts/charts')>()),
  NetWorthChart: (props: { data: NetWorthPoint[]; ccy?: string }) => {
    hero.props = props
    return <div data-testid="hero-chart" />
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
  hero.props = null
})

function renderDashboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const switchTo = (c: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Display currency' })).getByRole('button', { name: c }))
const withInvest = () => hero.props?.data.filter((p) => p.invest != null) ?? []

describe('dashboard has no Plan card', () => {
  it('shows no plan summary and does not even load the plans', async () => {
    const plans = vi.spyOn(mockApi, 'plans')
    const vsActual = vi.spyOn(mockApi, 'planVsActual')
    renderDashboard()
    await screen.findByTestId('hero-chart')
    await screen.findByText('Changes by asset class')
    expect(screen.queryByText(/^Plan 20\d\d$/)).toBeNull()
    expect(screen.queryByRole('link', { name: /plan/i })).toBeNull()
    expect(plans).not.toHaveBeenCalled()
    expect(vsActual).not.toHaveBeenCalled()
  })
})

describe('hero chart invest series', () => {
  it('merges the invest points with the net-worth points by date', async () => {
    renderDashboard()
    await waitFor(() => expect(withInvest().length).toBeGreaterThan(0))
    const data = hero.props!.data
    expect(data.map((p) => p.date)).toEqual([...data.map((p) => p.date)].sort())
    expect(new Set(data.map((p) => p.date)).size).toBe(data.length)
    // Every mock invest date is also a week with a net-worth value.
    const invest = await mockApi.historyInvestPortfolio()
    for (const point of invest) expect(data.find((p) => p.date === point.date)!.invest).toBe(Number(point.value_base))
    expect(data.every((p) => p.value !== null)).toBe(true)
  })

  it('keeps an invest point on a date that has no net-worth point, and draws it as its own entry', async () => {
    const real = await mockApi.historyInvestPortfolio()
    vi.spyOn(mockApi, 'historyInvestPortfolio').mockResolvedValue([...real, { date: '2026-10-31', value_base: '123000.0000', source: 'manual' as const }].sort((a, b) => a.date.localeCompare(b.date)))
    renderDashboard()
    await waitFor(() => expect(hero.props?.data.some((p) => p.date === '2026-10-31')).toBe(true))
    expect(hero.props!.data.find((p) => p.date === '2026-10-31')).toEqual({ date: '2026-10-31', value: null, invest: 123000 })
  })

  it('converts each invest point at the rate of its own date, and leaves out a date without a rate', async () => {
    const real = await mockApi.historyInvestPortfolio()
    vi.spyOn(mockApi, 'historyInvestPortfolio').mockResolvedValue([...real, { date: '2026-10-31', value_base: '123000.0000', source: 'manual' as const }].sort((a, b) => a.date.localeCompare(b.date)))
    renderDashboard()
    await waitFor(() => expect(withInvest().length).toBeGreaterThan(0))
    switchTo('USD')
    await waitFor(() => expect(hero.props?.ccy).toBe('USD'))
    const rates = new Map((await mockApi.fxSeries('USD')).map((r) => [r.date, r.rate_to_base]))
    const data = hero.props!.data
    for (const point of real) {
      expect(data.find((p) => p.date === point.date)!.invest).toBe(Number(divideDecimal(point.value_base, rates.get(point.date)!, 2)))
    }
    // The extra date has no rate in the series: it is not plotted at all, never at a rate of 1, and the page says so.
    expect(data.some((p) => p.date === '2026-10-31')).toBe(false)
    expect((await screen.findByText(/1 invest-portfolio point has no USD rate and is not shown/)).getAttribute('role')).toBe('status')
  })

  it('shows no such notice in RUB, nor for a point dated after the latest week (dropped silently)', async () => {
    const real = await mockApi.historyInvestPortfolio()
    vi.spyOn(mockApi, 'historyInvestPortfolio').mockResolvedValue([...real, { date: '2026-12-31', value_base: '123000.0000', source: 'manual' as const }])
    renderDashboard()
    await waitFor(() => expect(withInvest().length).toBeGreaterThan(0))
    expect(hero.props!.data.some((p) => p.date === '2026-12-31')).toBe(false)
    switchTo('USD')
    await waitFor(() => expect(hero.props?.ccy).toBe('USD'))
    expect(screen.queryByText(/invest-portfolio point/)).toBeNull()
  })

  it('draws net worth alone when the invest history cannot be loaded', async () => {
    vi.spyOn(mockApi, 'historyInvestPortfolio').mockRejectedValue(new Error('boom'))
    renderDashboard()
    await screen.findByTestId('hero-chart')
    await waitFor(() => expect(hero.props?.data.length).toBeGreaterThan(0))
    expect(withInvest()).toHaveLength(0)
  })
})
