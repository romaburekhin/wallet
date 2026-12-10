import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { components } from '@/api/schema'
import { formatMoney } from '@/lib/money'
import { MemoryRouter } from 'react-router-dom'
import { DashboardPage } from './DashboardPage'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['FxRatePoint']

const state = vi.hoisted(() => ({ list: [] as unknown[], fx: [] as unknown[] }))

vi.mock('@/api/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hooks')>()),
  useSnapshots: () => ({ isPending: false, isError: false, data: state.list }),
  useSnapshot: () => ({ isPending: true, isError: false, data: undefined }),
  useAssetClassHistory: () => ({ isPending: false, isError: false, data: [] }),
  useFxSeries: () => ({ isPending: false, isError: false, data: state.fx }),
  useInvestHistory: () => ({ isPending: true, isError: false, data: undefined }),
}))

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

function snap(id: number, date: string, net: string): Summary {
  return { id, date, status: 'final', source: 'app', note: null, totals: { assets_base: net, liabilities_base: '0.0000', net_worth_base: net } }
}

// Newest first, like the API. Latest 16 Nov 2026: month baseline 16 Oct 2026, YTD baseline 26 Dec 2025.
const HISTORY = [
  snap(5, '2026-11-16', '1500000.0000'),
  snap(4, '2026-11-09', '1400000.0000'),
  snap(3, '2026-10-16', '1200000.0000'),
  snap(2, '2026-10-09', '1100000.0000'),
  snap(1, '2025-12-26', '1000000.0000'),
]

/** The grid row of a period: its cells' text, in order (label, percent chip, amount, baseline date). */
/** The percent chip of a period row: its tone class says the direction. */
const chip = (label: string) => screen.getByRole('rowheader', { name: label }).closest('tr')!.children[1].firstElementChild
const row = (label: string) => {
  const tr = screen.getByRole('rowheader', { name: label }).closest('tr')!
  return Array.from(tr.children).map((c) => (c.textContent ?? '').trim())
}

describe('Dashboard period deltas', () => {
  it('shows week, month and year-to-date lines with signed amounts and baseline dates', () => {
    state.list = HISTORY
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(row('Week')).toEqual(['Week', '+7.1%', '+₽100,000', 'since Nov 9'])
    expect(row('Month')).toEqual(['Month', '+25.0%', '+₽300,000', 'since Oct 16'])
    // The year is shown only when it differs from the latest snapshot's year.
    expect(row('YTD')).toEqual(['YTD', '+50.0%', '+₽500,000', 'since Dec 26, 2025'])
    for (const l of ['Week', 'Month', 'YTD']) expect(chip(l)!.className).toContain('bg-positive-bg')
    expect(screen.queryByText(/arrive in phase 3/)).toBeNull()
    expect(screen.queryByText(/includes liabilities/)).toBeNull()
  })

  it('hides a line that has no baseline', () => {
    state.list = [HISTORY[0], HISTORY[1]] // two weeks: no month and no year baseline
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(row('Week')[2]).toBe('+₽100,000')
    expect(screen.queryByRole('rowheader', { name: 'Month' })).toBeNull()
    expect(screen.queryByRole('rowheader', { name: 'YTD' })).toBeNull()
  })

  it('hides only the year line when the history starts this year', () => {
    state.list = HISTORY.slice(0, 4)
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(row('Month')[2]).toBe('+₽300,000')
    expect(screen.queryByRole('rowheader', { name: 'YTD' })).toBeNull()
  })

  it('converts each baseline at its own date rate in USD', () => {
    state.list = HISTORY
    state.fx = [
      ['2026-11-16', '100'], // 1,500,000 -> 15,000
      ['2026-11-09', '100'], // 1,400,000 -> 14,000
      ['2026-10-16', '120'], // 1,200,000 -> 10,000
      ['2026-10-09', '100'],
      ['2025-12-26', '50'], //  1,000,000 -> 20,000
    ].map(([date, rate]): Point => ({ date, rate_to_base: `${rate}.00000000`, rate_date: date, source: 'cbr' }))
    window.localStorage.setItem('wallet.displayCurrency', 'USD')
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const usd = (v: string) => formatMoney(v, 'USD', { digits: 0, signed: true })
    expect(row('Week')[2]).toBe(`${usd('1000')}`)
    expect(row('Month')[2]).toBe(`${usd('5000')}`) // converting the RUB delta at one rate would not give this
    expect(row('YTD')[2]).toBe(`${usd('-5000')}`)
    expect(chip('Week')!.className).toContain('bg-positive-bg')
    expect(chip('YTD')!.className).toContain('bg-negative-bg')
  })
})
