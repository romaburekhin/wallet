import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { components } from '@/api/schema'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { formatMoney } from '@/lib/money'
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

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

// Made-up weeks. The oldest one holds receivables as a netted line (no liability row), so older periods have a class that cannot be compared.
const WEEKS = [
  { id: 1, date: '2025-12-26', source: 'legacy_import', net: '1000000.0000', rows: { bond: '100000', bank_cash: '400000', receivable: '500000' } },
  { id: 2, date: '2026-10-16', source: 'legacy_import', net: '1200000.0000', rows: { bond: '150000', bank_cash: '500000', receivable: '550000' } },
  { id: 3, date: '2026-11-09', source: 'legacy_import', net: '1400000.0000', rows: { bond: '200000', bank_cash: '600000', receivable: '700000', liability: '-100000' } },
  { id: 4, date: '2026-11-16', source: 'app', net: '1550000.0000', rows: { bond: '300000', bank_cash: '600000', receivable: '700000', crypto: '100000', liability: '-150000' } },
] as const

function load() {
  state.list = WEEKS.map((w): Summary => ({ id: w.id, date: w.date, status: 'final', source: w.source, note: null, totals: { assets_base: w.net, liabilities_base: '0.0000', net_worth_base: w.net } })).reverse()
  state.history = WEEKS.map((w) => ({ snapshot_id: w.id, date: w.date, by_asset_class: Object.entries(w.rows).map(([asset_class, v]) => ({ asset_class, value_base: `${v}.0000` })) }))
}

const money = (v: string, signed = false) => formatMoney(v, 'RUB', { digits: 0, signed })
const chart = (period: string) => screen.getByRole('list', { name: `Change by asset class, ${period}` })
const items = (period: string) => within(chart(period)).getAllByRole('listitem')
const steps = (period: string) => items(period).slice(0, -1).map((li) => li.textContent)
const group = (name: string) => within(screen.getByRole('group', { name }))
const pressed = (name: string, button: string) => group(name).getByRole('button', { name: button }).getAttribute('aria-pressed')

describe('Changes by asset class chart, All portfolio', () => {
  it('opens on the chart and the Week period, with no table', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(screen.queryByRole('table', { name: 'Changes by asset class' })).toBeNull()
    expect(pressed('Changes view', 'Chart')).toBe('true')
    expect(pressed('Chart period', 'Week')).toBe('true')
    expect(chart('Week')).toBeTruthy()
  })

  it('lists every step as text: gains first, then losses, then the net change', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(steps('Week')).toEqual([`Bonds${money('100000', true)}`, `Crypto${money('100000', true)}`, `Liabilities${money('-50000', true)}`])
    const net = items('Week').at(-1)!
    expect(net.textContent).toContain('Net change')
    expect(net.textContent).toContain(money('150000', true))
  })

  it('has no drill-down: no class step is a button', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(within(chart('Week')).queryAllByRole('button')).toHaveLength(0)
  })

  it('hides the bars from assistive technology and colours the amounts by sign', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const [bonds, , liabilities] = items('Week')
    expect(bonds.querySelector('[data-bar]')!.closest('[aria-hidden]')).toBeTruthy()
    expect(within(bonds).getByText(money('100000', true)).className).toContain('text-positive')
    expect(within(liabilities).getByText(money('-50000', true)).className).toContain('text-negative')
  })

  it('shows the start and end values with their full dates and the change pill', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const card = screen.getByRole('heading', { name: 'Changes by asset class' }).closest('section, div[class*="card"], div')!.parentElement!
    const text = card.textContent!
    expect(text).toContain(`${money('1400000')}Nov 9, 2026`)
    expect(text).toContain(`${money('1550000')}Nov 16, 2026`)
    expect(within(card as HTMLElement).getByText((_, e) => e?.tagName === 'SPAN' && e.className.includes('bg-positive-bg'))).toBeTruthy()
  })

  it('puts the baseline date under the start and Today under the end of the net change bar', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    const net = items('Week').at(-1)!
    expect(within(net).getByText('Nov 9')).toBeTruthy()
    expect(within(net).getByText('Today')).toBeTruthy()
  })

  it('changes the steps and the start date when the period changes, and remembers it', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    fireEvent.click(group('Chart period').getByRole('button', { name: 'Month' }))
    expect(pressed('Chart period', 'Month')).toBe('true')
    expect(screen.queryByRole('list', { name: 'Change by asset class, Week' })).toBeNull()
    // Receivables and liabilities are netted in the Oct 16 week, so they leave no step and their changes cancel in the remainder.
    expect(steps('Month')).toEqual([`Bonds${money('150000', true)}`, `Bank accounts${money('100000', true)}`, `Crypto${money('100000', true)}`])
    expect(within(items('Month').at(-1)!).getByText('Oct 16')).toBeTruthy()
    expect(within(items('Month').at(-1)!).getByText('Today')).toBeTruthy()
    expect(window.localStorage.getItem('wallet.dashboard.classPeriod.net-worth')).toBe('month')
  })

  it('shows a Not comparable step for the classes that cannot be compared with an older week', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    fireEvent.click(group('Chart period').getByRole('button', { name: 'YTD' }))
    // Receivables (+200k) and liabilities (-150k) cannot be compared with the netted baseline: their net +50k is the remainder.
    expect(steps('YTD')).toEqual([`Bank accounts${money('200000', true)}`, `Bonds${money('200000', true)}`, `Crypto${money('100000', true)}`, `Not comparable${money('50000', true)}`])
  })

  it('says so when the period has no baseline', () => {
    load()
    state.list = (state.list as Summary[]).slice(0, 1)
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(screen.getByText('Not enough history for this period.')).toBeTruthy()
    expect(screen.queryByRole('list', { name: /Change by asset class/ })).toBeNull()
  })

  it('switches to the table, hides the period switch there, and remembers the view', () => {
    load()
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    fireEvent.click(group('Changes view').getByRole('button', { name: 'Table' }))
    expect(screen.getByRole('table', { name: 'Changes by asset class' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Chart period' })).toBeNull()
    expect(pressed('Changes view', 'Table')).toBe('true')
    expect(window.localStorage.getItem('wallet.dashboard.classView.net-worth')).toBe('table')
  })

  it('restores the remembered view and period, and ignores garbage', () => {
    load()
    window.localStorage.setItem('wallet.dashboard.classPeriod.net-worth', 'm3')
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(pressed('Chart period', '3M')).toBe('true')
    cleanup()
    window.localStorage.setItem('wallet.dashboard.classView.net-worth', 'pie')
    window.localStorage.setItem('wallet.dashboard.classPeriod.net-worth', '{')
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(pressed('Changes view', 'Chart')).toBe('true')
    expect(pressed('Chart period', 'Week')).toBe('true')
  })
})

describe('Changes by asset class chart, Invest portfolio', () => {
  beforeEach(() => {
    setMockDelay(0)
    resetMockState()
    window.localStorage.setItem('wallet.dashboardScope', 'invest')
  })

  function renderInvest() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('opens on the chart, with the table and the period switch', async () => {
    renderInvest()
    expect(await screen.findByRole('list', { name: 'Change by asset class, Week' })).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'Changes by asset class' })).toBeNull()
    expect(pressed('Changes view', 'Chart')).toBe('true')
    expect(pressed('Chart period', 'Week')).toBe('true')
  })

  it('lists invest classes only (no assets), and dates the labels from the position-level weeks', async () => {
    renderInvest()
    const list = await screen.findByRole('list', { name: 'Change by asset class, Week' })
    const history = await mockApi.historyInvestByAsset()
    const dates = history.weeks.map((w) => w.date).sort()
    const net = within(list).getAllByRole('listitem').at(-1)!
    const day = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${dates.at(-2)}T00:00:00Z`))
    expect(within(net).getByText(day)).toBeTruthy()
    expect(within(net).getByText('Today')).toBeTruthy()
    const labels = within(list).getAllByRole('listitem').slice(0, -1).map((li) => li.textContent!)
    for (const asset of history.assets) expect(labels.some((t) => t.includes(asset.name))).toBe(false)
  })

  it('opens a class into its assets on click and closes it on a second click', async () => {
    renderInvest()
    const list = await screen.findByRole('list', { name: 'Change by asset class, Week' })
    const history = await mockApi.historyInvestByAsset()
    const before = within(list).getAllByRole('listitem').length
    const buttons = within(list).getAllByRole('button')
    expect(buttons.length).toBeGreaterThan(0)
    expect(buttons.every((b) => b.getAttribute('aria-expanded') === 'false')).toBe(true)
    fireEvent.click(buttons[0])
    expect(buttons[0].getAttribute('aria-expanded')).toBe('true')
    const opened = within(list).getAllByRole('listitem')
    expect(opened.length).toBeGreaterThan(before)
    expect(opened.some((li) => history.assets.some((a) => li.textContent!.includes(a.name)))).toBe(true)
    fireEvent.click(buttons[0])
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false')
    expect(within(list).getAllByRole('listitem')).toHaveLength(before)
  })

  it('switches to the table, where a class row still opens its assets, and remembers the view per card', async () => {
    renderInvest()
    await screen.findByRole('list', { name: 'Change by asset class, Week' })
    fireEvent.click(group('Changes view').getByRole('button', { name: 'Table' }))
    const table = await screen.findByRole('table', { name: 'Changes by asset class' })
    fireEvent.click(within(table).getByRole('button', { name: /Shares/ }))
    expect(within(table).getByRole('rowheader', { name: 'Large Bank, Shares' })).toBeTruthy()
    expect(window.localStorage.getItem('wallet.dashboard.classView.invest')).toBe('table')
    expect(window.localStorage.getItem('wallet.dashboard.classView.net-worth')).toBeNull()
  })

  it('changes the period and remembers it', async () => {
    renderInvest()
    await screen.findByRole('list', { name: 'Change by asset class, Week' })
    fireEvent.click(group('Chart period').getByRole('button', { name: 'YTD' }))
    await waitFor(() => expect(window.localStorage.getItem('wallet.dashboard.classPeriod.invest')).toBe('ytd'))
    // The mock weeks do not reach a year-to-date baseline.
    expect(screen.getByText('Not enough history for this period.')).toBeTruthy()
  })
})
