import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { cloneElement, type ReactElement } from 'react'
import type { components } from '@/api/schema'
import { MemoryRouter } from 'react-router-dom'
import { DashboardPage } from './DashboardPage'

type Summary = components['schemas']['SnapshotSummary']

const state = vi.hoisted(() => ({ list: [] as unknown[], history: [] as unknown[] }))

vi.mock('@/api/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hooks')>()),
  useSnapshots: () => ({ isPending: false, isError: false, data: state.list }),
  useSnapshot: () => ({ isPending: true, isError: false, data: undefined }),
  useAssetClassHistory: () => ({ isPending: false, isError: false, data: state.history }),
  useFxSeries: () => ({ isPending: false, isError: false, data: [] }),
  useInvestHistory: () => ({ isPending: true, isError: false, data: undefined }),
}))

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number; height?: number }> }) => cloneElement(children, { width: 800, height: 280 }),
  }
})

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

const DATES = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23']
const NET = ['1000000.0000', '1100000.0000', '1050000.0000', '1155000.0000']
const BONDS = ['100000.0000', '100000.0000', '80000.0000', '80000.0000']

/** Latest week by value: bank_cash 500k, share 300k, bond 80k, receivable 10k, liability last. `legacyFirst` makes weeks 1-2 netted. */
function load(legacyFirst = false) {
  state.list = DATES.map(
    (date, i): Summary => ({
      id: i + 1,
      date,
      status: 'final',
      source: legacyFirst && i < 2 ? 'legacy_import' : 'app',
      note: null,
      totals: { assets_base: NET[i], liabilities_base: '0.0000', net_worth_base: NET[i] },
    }),
  ).reverse()
  state.history = DATES.map((date, i) => ({
    snapshot_id: i + 1,
    date,
    by_asset_class: [
      { asset_class: 'bond', value_base: BONDS[i] },
      { asset_class: 'bank_cash', value_base: '500000.0000' },
      { asset_class: 'share', value_base: '300000.0000' },
      { asset_class: 'receivable', value_base: '10000.0000' },
      ...(legacyFirst && i < 2 ? [] : [{ asset_class: 'liability', value_base: '-900000.0000' }]),
    ],
  }))
}

const heat = () => within(screen.getByRole('grid', { name: 'Weekly change by series and week' }))
const rowOf = (name: string) => heat().getByRole('rowheader', { name }).parentElement!
const cells = (name: string) => Array.from(rowOf(name).querySelectorAll<HTMLElement>('[role="gridcell"]'))

describe('Weekly change heatmap card', () => {
  it('shows net worth first, then the classes ordered by latest value with liabilities last, and one column per week', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const labels = heat().getAllByRole('rowheader').map((h) => h.textContent)
    expect(labels).toEqual(['Net worth', 'Bank accounts', 'Shares', 'Bonds', 'Receivables', 'Liabilities'])
    expect(cells('Net worth')).toHaveLength(3)
  })

  it('orders the dashboard cards: heatmap, class changes, dynamics, then the breakdowns; no Weekly change line card', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const titles = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(titles).toEqual(['Net worth', 'Weekly change heatmap', 'Changes by asset class', 'Dynamics by asset class', 'By asset class', 'By currency'])
  })

  it('colours up and down differently, leaves flat cells neutral, and labels cells with series, week and value', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const [up, down] = cells('Net worth')
    expect(up.style.background).toContain('--heat-positive')
    expect(down.style.background).toContain('--heat-negative')
    expect(up.getAttribute('aria-label')).toBe('Net worth, Nov 9, 2026: +10.0%')
    const flat = cells('Bank accounts')[0]
    expect(flat.style.background).toBe('')
    expect(flat.getAttribute('aria-label')).toBe('Bank accounts, Nov 9, 2026: 0.0%')
  })

  it('prints compact values in the cells and switches to rubles', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    // Percent mode shows only the percent; rubles mode shows the amount with the percent underneath.
    expect(cells('Net worth')[0].textContent).toBe('+10.0%')
    fireEvent.click(screen.getByRole('button', { name: 'Show heatmap in rubles' }))
    expect(cells('Net worth')[0].textContent).toBe('+₽100K+10.0%')
    expect(cells('Net worth')[0].getAttribute('aria-label')).toBe('Net worth, Nov 9, 2026: +₽100,000')
  })

  it('shows cell text only for the default 3M period, and hides it for 6M, 1Y and All', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const period = within(screen.getByRole('group', { name: 'Heatmap period' }))
    fireEvent.click(period.getByRole('button', { name: 'Last 6 months' }))
    expect(cells('Net worth')[0].textContent).toBe('')
    fireEvent.click(period.getByRole('button', { name: 'Last year' }))
    expect(cells('Net worth')[0].textContent).toBe('')
    fireEvent.click(period.getByRole('button', { name: 'Last 3 months' }))
    expect(cells('Net worth')[0].textContent).toBe('+10.0%')
  })

  it('shows a tooltip with the exact value on focus', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.focus(cells('Net worth')[1])
    const tip = within(screen.getByRole('tooltip'))
    expect(tip.getByText('Net worth')).toBeTruthy()
    expect(tip.getByText('Nov 16, 2026')).toBeTruthy()
    expect(tip.getByText('-4.5%')).toBeTruthy()
    fireEvent.blur(cells('Net worth')[1])
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('shows netted weeks as dotted not-comparable cells, with no footnote', () => {
    load(true)
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const receivable = cells('Receivables')
    expect(receivable.map((c) => c.getAttribute('data-missing'))).toEqual([null, 'netted', null])
    expect(receivable[1].getAttribute('aria-label')).toContain('not comparable')
    expect(screen.queryByText(/Dotted cells/)).toBeNull()
  })

  function loadMany() {
    const many = Array.from({ length: 110 }, (_, i) => new Date(Date.parse('2024-10-07T00:00:00Z') + i * 7 * 864e5).toISOString().slice(0, 10))
    state.list = many.map((date, i): Summary => ({ id: i + 1, date, status: 'final', source: 'app', note: null, totals: { assets_base: String(1000000 + i * 1000), liabilities_base: '0.0000', net_worth_base: String(1000000 + i * 1000) } })).reverse()
    state.history = many.map((date, i) => ({ snapshot_id: i + 1, date, by_asset_class: [{ asset_class: 'bank_cash', value_base: String(500000 + i * 100) }] }))
  }

  it('fits 100+ weeks by shrinking dense columns to 3px with a 1px gap, and pins the header corner over the labels', () => {
    loadMany()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    fireEvent.click(within(screen.getByRole('group', { name: 'Heatmap period' })).getByRole('button', { name: 'All weeks' }))
    const grid = screen.getByRole('grid', { name: 'Weekly change by series and week' })
    expect(cells('Net worth')).toHaveLength(109)
    expect(grid.style.minWidth).toContain('109 * (3px + 1px)')
    const header = grid.querySelector('[role="row"]')!
    expect(header.firstElementChild!.className).toContain('sticky')
    expect(header.className).toContain('gap-px')
    expect(header.firstElementChild!.getAttribute('role')).toBe('columnheader')
    expect(header.children).toHaveLength(110)
  })

  it('keeps exactly one tab stop when the grid shrinks under the focused cell', () => {
    loadMany()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const period = within(screen.getByRole('group', { name: 'Heatmap period' }))
    fireEvent.click(period.getByRole('button', { name: 'All weeks' }))
    const all = cells('Net worth')
    fireEvent.focus(all[all.length - 1])
    const stops = () => screen.getAllByRole('gridcell').filter((c) => c.getAttribute('tabindex') === '0')
    expect(stops()).toHaveLength(1)
    fireEvent.click(period.getByRole('button', { name: 'Last 3 months' }))
    expect(stops()).toHaveLength(1)
  })

  it('drops the captions of the Weekly change and Dynamics cards', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(screen.queryByText(/Each week against the week before/)).toBeNull()
    expect(screen.queryByText(/Weeks from the spreadsheet show receivables/)).toBeNull()
    expect(screen.queryByText(/each class as a share of total assets/)).toBeNull()
  })
})
