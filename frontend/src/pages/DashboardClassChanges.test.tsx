import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { components } from '@/api/schema'
import { formatMoney } from '@/lib/money'
import { MemoryRouter } from 'react-router-dom'
import { DashboardPage } from './DashboardPage'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['FxRatePoint']

const state = vi.hoisted(() => ({ list: [] as unknown[], history: [] as unknown[], fx: [] as unknown[] }))

vi.mock('@/api/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hooks')>()),
  useSnapshots: () => ({ isPending: false, isError: false, data: state.list }),
  useSnapshot: () => ({ isPending: true, isError: false, data: undefined }),
  useAssetClassHistory: () => ({ isPending: false, isError: false, data: state.history }),
  useFxSeries: () => ({ isPending: false, isError: false, data: state.fx }),
  useInvestHistory: () => ({ isPending: true, isError: false, data: undefined }),
}))

// These tests are about the table: the cards open on the chart by default.
beforeEach(() => {
  window.localStorage.clear()
  window.localStorage.setItem('wallet.dashboard.classView.net-worth', 'table')
})
afterEach(cleanup)

// Shaped like the real data: early spreadsheet weeks hold receivables as one netted line (no liability row), the last
// spreadsheet week is already split, and the latest week comes from the app.
const WEEKS = [
  { id: 1, date: '2025-12-26', source: 'legacy_import', net: '1000000.0000', rows: { bond: '100000', bank_cash: '400000', receivable: '500000' } },
  { id: 2, date: '2026-10-16', source: 'legacy_import', net: '1200000.0000', rows: { bond: '150000', bank_cash: '500000', receivable: '550000' } },
  { id: 3, date: '2026-11-09', source: 'legacy_import', net: '1400000.0000', rows: { bond: '200000', bank_cash: '600000', receivable: '700000', liability: '-100000' } },
  { id: 4, date: '2026-11-16', source: 'app', net: '1550000.0000', rows: { bond: '300000', bank_cash: '600000', receivable: '700000', crypto: '100000', liability: '-150000' } },
] as const

function load() {
  state.list = WEEKS.map((w): Summary => ({ id: w.id, date: w.date, status: 'final', source: w.source, note: null, totals: { assets_base: w.net, liabilities_base: '0.0000', net_worth_base: w.net } })).reverse()
  state.history = WEEKS.map((w) => ({ snapshot_id: w.id, date: w.date, by_asset_class: Object.entries(w.rows).map(([asset_class, v]) => ({ asset_class, value_base: `${v}.0000` })) }))
  state.fx = []
}

const table = () => within(screen.getByRole('table', { name: 'Changes by asset class' }))
const rowOf = (label: string) => table().getByRole('rowheader', { name: label }).closest('tr')!
/** The text of a row as (label, value, week, month, YTD); a period cell holds its amount and the percent under it. The 3M and 6M cells sit between month and YTD. */
const cells = (label: string) => {
  const c = Array.from(rowOf(label).children).map((e) => (e.textContent ?? '').trim())
  return [c[0], c[6], c[1], c[2], c[5]]
}
/** The cell of a period (week, month, ytd) in a row: label, then one cell per period (week, month, 3M, 6M, YTD), then the value. */
const periodCell = (label: string, period: 0 | 1 | 2) => rowOf(label).children[[1, 2, 5][period]]
const money = (v: string, signed = false) => formatMoney(v, 'RUB', { digits: 0, signed })

describe('Changes by asset class card', () => {
  it('lists the classes of the latest week by value, then Liabilities, then Net worth', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const labels = table().getAllByRole('rowheader').map((h) => h.textContent)
    expect(labels).toEqual(['Receivables', 'Bank accounts', 'Bonds', 'Crypto', 'Liabilities', 'Net worth'])
  })

  it('shows the value, and the signed amount and percent for week, month and YTD', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(cells('Bonds')).toEqual(['Bonds', money('300000'), `${money('100000', true)}+50.0%`, `${money('150000', true)}+100.0%`, `${money('200000', true)}+200.0%`])
    expect(cells('Bank accounts')[3]).toBe(`${money('100000', true)}+20.0%`)
  })

  it('greys a change that rounds to zero and colours the others', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const [week, month] = [periodCell('Bank accounts', 0), periodCell('Bank accounts', 1)]
    expect(week.textContent).toContain('₽0')
    // The amount line is the first span of the text block; flat is muted, a real change is not.
    const amount = (cell: Element) => cell.querySelector('.flex-col > span')!
    expect(amount(week).textContent).toContain('₽0')
    expect(amount(week).parentElement!.classList.contains('text-muted-foreground')).toBe(true)
    expect(amount(month).parentElement!.classList.contains('text-muted-foreground')).toBe(false)
    expect(week.querySelector('[data-bar]')).toBeNull() // flat: no coloured bar
    expect(month.querySelector('[data-bar="up"]')).toBeTruthy()
    expect(periodCell('Liabilities', 0).querySelector('[data-bar="down"]')).toBeTruthy() // -150k vs -100k: a loss
  })

  it('treats a change that rounds to zero as flat, and 0.9 (which rounds to 1) as a change', () => {
    load()
    const withLatestCash = (v: string) => state.history.map((h) => {
      const row = h as { snapshot_id: number; date: string; by_asset_class: { asset_class: string; value_base: string }[] }
      return row.snapshot_id === 4 ? { ...row, by_asset_class: row.by_asset_class.map((r) => (r.asset_class === 'bank_cash' ? { ...r, value_base: v } : r)) } : row
    })
    const original = state.history
    state.history = withLatestCash('600000.4000') // +0.40 against 600,000
    const { unmount } = render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(periodCell('Bank accounts', 0).querySelector('[data-bar="up"]')).toBeNull()
    unmount()
    state.history = withLatestCash('600000.9000') // +0.90
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(periodCell('Bank accounts', 0).querySelector('[data-bar="up"]')).toBeTruthy()
    state.history = original
  })

  it('shows a dash for a missing baseline: a class missing there counts as 0 in the amount, with no percent', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const crypto = cells('Crypto')
    expect(crypto[2]).toBe(`${money('100000', true)}—`)
    expect(crypto[4]).toBe(`${money('100000', true)}—`)
  })

  it('shows a dash with a tooltip for receivables and liabilities against a netted week, but not for other classes, and no caption', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    // Week: the previous week is split, so it is comparable. Month and YTD baselines are netted weeks.
    expect(cells('Receivables')[2]).toContain('₽0')
    for (const label of ['Receivables', 'Liabilities']) {
      for (const period of [1, 2] as const) {
        const cell = periodCell(label, period)
        expect(cell.textContent).toBe('—')
        expect(cell.querySelector('[title^="Not comparable"]')).toBeTruthy()
      }
    }
    expect(cells('Bonds')[3]).not.toBe('—')
    expect(screen.queryByText(/A dash on receivables or liabilities/)).toBeNull()
    expect(screen.queryByText(/Week is against the previous week/)).toBeNull()
  })

  it('has net worth rows equal to the hero deltas', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const heroTable = within(screen.getByRole('table', { name: 'Net worth change' }))
    // Hero rows are (label, percent chip, amount, baseline date).
    const hero = ['Week', 'Month', 'YTD'].map((l) => {
      const c = Array.from(heroTable.getByRole('rowheader', { name: l }).closest('tr')!.children).map((e) => (e.textContent ?? '').trim())
      return [c[2], c[1]]
    })
    const net = cells('Net worth')
    expect(net[1]).toBe(money('1550000'))
    hero.forEach(([amount, pct], i) => expect(net[2 + i]).toBe(`${amount}${pct}`))
    expect(net[2]).toBe(`${money('150000', true)}+10.7%`)
  })

  it('converts each week at its own date rate in USD', () => {
    load()
    const rates: Record<string, string> = { '2025-12-26': '50', '2026-10-16': '100', '2026-11-09': '100', '2026-11-16': '100' }
    state.fx = Object.entries(rates).map(([date, rate]): Point => ({ date, rate_to_base: `${rate}.00000000`, rate_date: date, source: 'cbr' }))
    window.localStorage.setItem('wallet.displayCurrency', 'USD')
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const usd = (v: string, signed = false) => formatMoney(v, 'USD', { digits: 0, signed })
    // Bonds: 100,000 RUB at 50 is $2,000 at the YTD baseline, 300,000 at 100 is $3,000 now: +$1,000 (one rate would say +$2,000).
    expect(cells('Bonds')[1]).toBe(usd('3000'))
    expect(cells('Bonds')[4]).toBe(`${usd('1000', true)}+50.0%`)
    expect(cells('Bonds')[4]).not.toContain(usd('2000', true))
  })

  it('isolates a class from its row, like the breakdown rows', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const row = table().getByRole('rowheader', { name: 'Bonds' }).closest('tr')!
    fireEvent.click(row)
    expect(table().getByRole('button', { name: 'Bonds' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(screen.getByRole('list', { name: 'Asset classes' })).getByRole('button', { name: 'Bonds' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(row)
    expect(table().getByRole('button', { name: 'Bonds' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('sits right after the hero, before the heatmap and Dynamics', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const titles = screen.getAllByText(/^(Weekly change heatmap|Changes by asset class|Dynamics by asset class)$/).map((e) => e.textContent)
    expect(titles).toEqual(['Changes by asset class', 'Weekly change heatmap', 'Dynamics by asset class'])
  })
})

describe('Changes by asset class headers', () => {
  it('names every sort control: asset class, value, and an amount and a percent button under each period', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(table().getAllByRole('columnheader')).toHaveLength(7)
    for (const name of ['Asset class', 'Week change', 'Week change, percent', 'Month change', 'Month change, percent', '3M change', '3M change, percent', '6M change', '6M change, percent', 'YTD change', 'YTD change, percent', 'Value']) {
      expect(table().getByRole('button', { name })).toBeTruthy()
    }
  })

  it('marks the period header sorted when the sort is by its percent button', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const header = table().getByRole('button', { name: 'Week change, percent' }).closest('th')!
    expect(header.getAttribute('aria-sort')).toBeNull()
    fireEvent.click(within(header).getByRole('button', { name: 'Week change, percent' }))
    expect(header.getAttribute('aria-sort')).toBe('descending')
  })

  it('shows the display currency symbol in the amount cells', () => {
    load()
    const rates: Record<string, string> = { '2025-12-26': '50', '2026-10-16': '100', '2026-11-09': '100', '2026-11-16': '100' }
    state.fx = Object.entries(rates).map(([date, rate]): Point => ({ date, rate_to_base: `${rate}.00000000`, rate_date: date, source: 'cbr' }))
    window.localStorage.setItem('wallet.displayCurrency', 'USD')
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(periodCell('Bonds', 0).textContent).toContain('$')
    expect(rowOf('Bonds').textContent).not.toContain('₽')
  })

  it('sorts by a header click: biggest week change first, then smallest, then back; Net worth stays last and the sort is remembered', () => {
    load()
    const labels = () => table().getAllByRole('rowheader').map((h) => h.textContent)
    const header = () => table().getByRole('button', { name: 'Week change' }).closest('th')!
    const { unmount } = render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const before = labels()
    fireEvent.click(within(header()).getByRole('button', { name: 'Week change' }))
    expect(header().getAttribute('aria-sort')).toBe('descending')
    // Week changes: bonds +100,000, crypto +100,000 (new), liabilities -50,000, the rest 0.
    expect(labels().slice(0, 2).sort()).toEqual(['Bonds', 'Crypto'])
    expect(labels().at(-2)).toBe('Liabilities')
    expect(labels().at(-1)).toBe('Net worth')
    fireEvent.click(within(header()).getByRole('button', { name: 'Week change' }))
    expect(header().getAttribute('aria-sort')).toBe('ascending')
    expect(labels()[0]).toBe('Liabilities')
    expect(labels().at(-1)).toBe('Net worth')
    unmount()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(header().getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(within(header()).getByRole('button', { name: 'Week change' }))
    expect(header().getAttribute('aria-sort')).toBeNull()
    expect(labels()).toEqual(before)
  })

})
