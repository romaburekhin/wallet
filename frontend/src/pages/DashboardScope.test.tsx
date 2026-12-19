import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import type { NetWorthPoint } from '@/components/charts/charts'
import { compareDecimal, decimalSub, decimalSum, divideDecimal, formatMoney } from '@/lib/money'
import { DashboardPage } from './DashboardPage'

// Both hero charts are probes that record the data they are given (no SVG in jsdom anyway).
const hero = vi.hoisted(() => ({ net: null as null | { data: NetWorthPoint[] }, invest: null as null | { data: { date: string; value: number }[]; ccy?: string } }))
vi.mock('@/components/charts/charts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/charts/charts')>()),
  NetWorthChart: (props: { data: NetWorthPoint[] }) => {
    hero.net = props
    return <div data-testid="net-chart" />
  },
  InvestChart: (props: { data: { date: string; value: number }[]; ccy?: string }) => {
    hero.invest = props
    return <div data-testid="invest-chart" />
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
  // These tests are about the table: the cards open on the chart by default.
  window.localStorage.setItem('wallet.dashboard.classView.invest', 'table')
  window.localStorage.setItem('wallet.dashboard.classView.net-worth', 'table')
  hero.net = null
  hero.invest = null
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

const scope = (name: 'All portfolio' | 'Invest portfolio') => within(screen.getByRole('group', { name: 'Portfolio scope' })).getByRole('button', { name })
const switchTo = (c: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Display currency' })).getByRole('button', { name: c }))
const titles = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)

async function renderInvest() {
  window.localStorage.setItem('wallet.dashboardScope', 'invest')
  renderDashboard()
  await screen.findByTestId('invest-chart')
  await screen.findByRole('grid', { name: 'Weekly change by series and week' })
}

describe('scope switcher', () => {
  it('starts on All portfolio and shows the All cards', async () => {
    renderDashboard()
    await screen.findByTestId('net-chart')
    expect(scope('All portfolio').getAttribute('aria-pressed')).toBe('true')
    expect(scope('Invest portfolio').getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByTestId('invest-chart')).toBeNull()
  })

  it('switches to Invest, and remembers it for the next visit', async () => {
    renderDashboard()
    await screen.findByTestId('net-chart')
    fireEvent.click(scope('Invest portfolio'))
    await screen.findByTestId('invest-chart')
    expect(window.localStorage.getItem('wallet.dashboardScope')).toBe('invest')
    expect(screen.queryByTestId('net-chart')).toBeNull()
    cleanup()
    renderDashboard()
    await screen.findByTestId('invest-chart')
    expect(scope('Invest portfolio').getAttribute('aria-pressed')).toBe('true')
    // And back again.
    fireEvent.click(scope('All portfolio'))
    await screen.findByTestId('net-chart')
    expect(window.localStorage.getItem('wallet.dashboardScope')).toBe('all')
  })

  it('sits next to the currency switch, and falls back to All when storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    renderDashboard()
    await screen.findByTestId('net-chart')
    expect(screen.getByRole('group', { name: 'Portfolio scope' }).parentElement).toBe(screen.getByRole('group', { name: 'Display currency' }).parentElement)
    fireEvent.click(scope('Invest portfolio'))
    await screen.findByTestId('invest-chart') // the choice still works for this visit
  })
})

describe('All mode', () => {
  it('keeps its cards, including By currency, and the net-worth hero with the invest line', async () => {
    renderDashboard()
    await screen.findByTestId('net-chart')
    await screen.findByRole('grid', { name: 'Weekly change by series and week' })
    expect(titles()).toEqual(['Net worth', 'Changes by asset class', 'Weekly change heatmap', 'Dynamics by asset class', 'By asset class', 'By currency'])
    const heatLabels = within(screen.getByRole('grid', { name: 'Weekly change by series and week' })).getAllByRole('rowheader').map((h) => h.textContent)
    expect(heatLabels[0]).toBe('Net worth')
    await waitFor(() => expect(hero.net?.data.some((p) => p.invest != null)).toBe(true))
    expect(screen.getByRole('table', { name: 'Net worth change' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Bank accounts' }).length).toBeGreaterThan(0) // the class table still isolates
  })
})

describe('Invest mode hero', () => {
  it('is titled Invest portfolio, shows the newest point on or before the latest final week, and plots the whole series', async () => {
    await renderInvest()
    const points = await mockApi.historyInvestPortfolio()
    const latest = points[points.length - 1]
    const table = screen.getByRole('table', { name: 'Invest portfolio change' })
    expect(screen.getAllByText('Invest portfolio').length).toBeGreaterThan(0)
    expect(screen.getAllByText(formatMoney(latest.value_base, 'RUB', { digits: 0 })).length).toBeGreaterThan(0)
    // Week: the point before the latest one (a decimal difference, not a float one).
    const before = points[points.length - 2]
    const weekRow = within(table).getByRole('row', { name: /Week/ })
    expect(weekRow.textContent).toContain(formatMoney(decimalSub(latest.value_base, before.value_base), 'RUB', { digits: 0, signed: true }))
    // The series reaches back to the manual points of the spring and is the only one drawn.
    expect(hero.invest!.data[0].date).toBe(points[0].date)
    expect(hero.invest!.data).toHaveLength(points.length)
    expect(hero.net).toBeNull()
  })

  it('shows a dash for a period without a baseline', async () => {
    await renderInvest()
    const table = screen.getByRole('table', { name: 'Invest portfolio change' })
    // The mock series starts in March 2026: there is no point on or before 31 December.
    expect(within(table).getByRole('row', { name: /YTD/ }).textContent).toContain('—')
    expect(within(table).getByRole('row', { name: /Week/ }).textContent).not.toContain('—')
  })

  it('says so when there are no invest values yet', async () => {
    vi.spyOn(mockApi, 'historyInvestPortfolio').mockResolvedValue([])
    window.localStorage.setItem('wallet.dashboardScope', 'invest')
    renderDashboard()
    await screen.findByText(/No invest-portfolio values yet/)
    expect(screen.queryByTestId('invest-chart')).toBeNull()
  })
})

describe('Invest mode cards', () => {
  it('has the same cards, Changes by asset class first, with By asset in place of By currency', async () => {
    await renderInvest()
    expect(titles()).toEqual(['Invest portfolio', 'Changes by asset class', 'Weekly change heatmap', 'Dynamics by asset class', 'By asset class', 'By asset'])
    expect(screen.queryByText('By currency')).toBeNull()
  })

  it('lists the invest total, then every asset by size regardless of class, in the heatmap', async () => {
    await renderInvest()
    const grid = within(screen.getByRole('grid', { name: 'Weekly change by series and week' }))
    const history = await mockApi.historyInvestByAsset()
    const latest = history.weeks.reduce((a, b) => (b.date > a.date ? b : a))
    const valueOf = (name: string) => latest.assets.find((a) => a.key === history.assets.find((x) => x.name === name)!.key)?.value_base ?? '0'
    const names = grid.getAllByRole('rowheader').map((h) => h.textContent!)
    expect(names[0]).toBe('Invest portfolio')
    const assets = names.slice(1)
    expect(assets).toHaveLength(history.assets.length)
    expect(assets.map(valueOf)).toEqual([...assets.map(valueOf)].sort((a, b) => compareDecimal(b, a)))
    // No class header rows, no folding.
    expect(names).not.toContain('Bonds')
    expect(names).not.toContain('Funds')
    expect(grid.queryByRole('button')).toBeNull()
    // The tooltip adds the ticker, which can be an ISIN; the accessible name has the class. A row has one cell per week with a week before it.
    expect(grid.getByRole('rowheader', { name: 'Corporate eurobond 2027, Bonds' }).getAttribute('title')).toBe('Corporate eurobond 2027 (EUROBOND-27)')
    const weeks = (await mockApi.historyInvestByAsset()).weeks.length
    expect(grid.getByRole('rowheader', { name: 'Large Bank, Shares' }).parentElement!.querySelectorAll('[role="gridcell"]')).toHaveLength(weeks - 1)
  })

  it('puts a class colour dot before every asset label in the heatmap', async () => {
    await renderInvest()
    const grid = within(screen.getByRole('grid', { name: 'Weekly change by series and week' }))
    const bond = grid.getByRole('rowheader', { name: 'Government bond 2038, Bonds' })
    expect(bond.querySelector('span[aria-hidden]')).toBeTruthy()
    expect(grid.getByRole('rowheader', { name: 'Invest portfolio' }).querySelector('span[aria-hidden]')).toBeNull()
  })

  it('shows the not-enough-weeks notice with fewer than two weeks', async () => {
    const full = await mockApi.historyInvestByAsset()
    vi.spyOn(mockApi, 'historyInvestByAsset').mockResolvedValue({ ...full, weeks: full.weeks.slice(-1) })
    window.localStorage.setItem('wallet.dashboardScope', 'invest')
    renderDashboard()
    await screen.findByText('Not enough finalized weeks to compare.')
  })

  it('has only invest classes in the changes table, and a class row opens its assets with their own periods', async () => {
    await renderInvest()
    const table = await screen.findByRole('table', { name: 'Changes by asset class' })
    const rows = () => within(table).getAllByRole('row').map((r) => (within(r).queryAllByRole('rowheader')[0]?.textContent ?? '').replace('▸', ''))
    expect(rows().slice(1)).toEqual(['Bonds', 'Funds', 'Shares', 'Invest portfolio'])
    const shares = within(table).getByRole('button', { name: /Shares/ })
    expect(shares.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(shares)
    expect(shares.getAttribute('aria-expanded')).toBe('true')
    expect(rows().slice(1)).toEqual(['Bonds', 'Funds', 'Shares', 'Large Bank', 'Search Corp', 'Invest portfolio'])
    // An asset row has a value and the three periods; the tooltip adds the ticker and the accessible name the class.
    const lbnk = within(table).getByRole('rowheader', { name: 'Large Bank, Shares' })
    expect(lbnk.getAttribute('title')).toBe('Large Bank (LBNK)')
    expect(shares.getAttribute('aria-controls')!.split(' ')).toContain(lbnk.parentElement!.id)
    // One cell for each of week, month, 3M, 6M and YTD (amount and percent together), then the value.
    expect(within(lbnk.parentElement!).getAllByRole('cell')).toHaveLength(6)
    // The mock history has no month or YTD baseline for a week that old a year back: YTD is a dash.
    expect(within(lbnk.parentElement!).getAllByRole('cell')[4].textContent).toBe('—')
    fireEvent.click(shares)
    expect(rows().slice(1)).toEqual(['Bonds', 'Funds', 'Shares', 'Invest portfolio'])
  })

  it('has class rows that are native buttons in the tab order (Enter and Space activation is up to the browser)', async () => {
    await renderInvest()
    const table = await screen.findByRole('table', { name: 'Changes by asset class' })
    const bonds = within(table).getByRole('button', { name: /Bonds/ })
    expect(bonds.tagName).toBe('BUTTON')
    expect(bonds.getAttribute('type')).toBe('button')
    expect(bonds.getAttribute('tabindex')).toBeNull()
    bonds.focus()
    expect(document.activeElement).toBe(bonds)
    fireEvent.click(bonds)
    expect(within(table).getByRole('rowheader', { name: 'Government bond 2038, Bonds' })).toBeTruthy()
    expect(bonds.getAttribute('aria-expanded')).toBe('true')
  })

  it('stacks the dynamics by invest class only, and isolates a class like the whole-portfolio card', async () => {
    await renderInvest()
    const legend = await screen.findByRole('list', { name: 'Asset classes' })
    expect(within(legend).getAllByRole('button').map((b) => b.textContent)).toEqual(['Bonds', 'Funds', 'Shares'])
    const whole = screen.getByRole('button', { name: 'Whole portfolio' })
    expect(whole.hasAttribute('disabled')).toBe(true)
    fireEvent.click(within(legend).getByRole('button', { name: 'Funds' }))
    expect(within(legend).getByRole('button', { name: 'Funds' }).getAttribute('aria-pressed')).toBe('true')
    expect(whole.hasAttribute('disabled')).toBe(false)
    // The percent view is on by default and the units switch still works.
    fireEvent.click(screen.getByRole('button', { name: 'Show in rubles' }))
    expect(screen.getByRole('button', { name: 'Show in rubles' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(whole)
    expect(whole.hasAttribute('disabled')).toBe(true)
  })

  it('has the invest classes of the latest week in By asset class', async () => {
    await renderInvest()
    const card = (await screen.findByRole('heading', { level: 2, name: 'By asset class' })).closest('section')!
    const text = card.textContent!
    expect(text).toContain('Bonds')
    expect(text).toContain('Funds')
    expect(text).toContain('Shares')
    expect(text).not.toContain('Bank accounts')
    expect(text).toContain('Invest portfolio')
  })

  it('has each asset with its value and share in By asset, largest first, with no Show all for a short list', async () => {
    await renderInvest()
    const card = (await screen.findByRole('heading', { level: 2, name: 'By asset' })).closest('section')!
    const items = within(card).getAllByRole('listitem')
    expect(items.map((i) => i.querySelector('span')!.textContent)).toEqual(['Government bond 2038', 'Index fund', 'Large Bank', 'Search Corp', 'Corporate eurobond 2027'])
    expect(items[0].textContent).toMatch(/%/)
    expect(within(card).queryByRole('button', { name: /Show all/ })).toBeNull()
  })
})

describe('By asset with a long list', () => {
  const assets = Array.from({ length: 12 }, (_, i) => ({ key: `position:${i + 1}`, name: `Asset number ${i + 1}`, ticker: null, asset_class: 'share' as const }))
  const week = (id: number, date: string, scale: number) => ({
    snapshot_id: id,
    date,
    assets: assets.map((a, i) => ({ key: a.key, asset_class: 'share' as const, value_base: `${(i + 1) * 1000 * scale}.0000` })),
  })

  it('shows the top 10 and a Show all toggle, with shares of the whole total', async () => {
    vi.spyOn(mockApi, 'historyInvestByAsset').mockResolvedValue({ assets, weeks: [week(1, '2026-11-05', 1), week(2, '2026-11-14', 1)] })
    await renderInvest()
    const card = (await screen.findByRole('heading', { level: 2, name: 'By asset' })).closest('section')!
    expect(within(card).getAllByRole('listitem')).toHaveLength(10)
    // The largest is 12000 of 78000: 15.4%, a share of all 12 assets, not of the 10 shown.
    expect(within(card).getAllByRole('listitem')[0].textContent).toContain('Asset number 12')
    expect(within(card).getAllByRole('listitem')[0].textContent).toContain('15.4%')
    const toggle = within(card).getByRole('button', { name: 'Show all 12' })
    fireEvent.click(toggle)
    expect(within(card).getAllByRole('listitem')).toHaveLength(12)
    expect(within(card).getAllByRole('listitem')[11].textContent).toContain('Asset number 1')
    fireEvent.click(within(card).getByRole('button', { name: 'Show top 10' }))
    expect(within(card).getAllByRole('listitem')).toHaveLength(10)
  })

  it('shows exactly 10 without a toggle', async () => {
    vi.spyOn(mockApi, 'historyInvestByAsset').mockResolvedValue({ assets: assets.slice(0, 10), weeks: [week(1, '2026-11-05', 1), week(2, '2026-11-14', 1)].map((w) => ({ ...w, assets: w.assets.slice(0, 10) })) })
    await renderInvest()
    const card = (await screen.findByRole('heading', { level: 2, name: 'By asset' })).closest('section')!
    expect(within(card).getAllByRole('listitem')).toHaveLength(10)
    expect(within(card).queryByRole('button', { name: /Show/ })).toBeNull()
  })
})

describe('Invest mode in another currency', () => {
  it('converts every week at the rate of its own date, never at 1', async () => {
    await renderInvest()
    const history = await mockApi.historyInvestByAsset()
    const rates = new Map((await mockApi.fxSeries('USD')).map((r) => [r.date, r.rate_to_base]))
    const totalOf = (i: number) => decimalSum(history.weeks[i].assets.map((a) => a.value_base))
    const last = history.weeks.length - 1
    const latestUsd = divideDecimal(totalOf(last), rates.get(history.weeks[last].date)!, 2)
    const previousUsd = divideDecimal(totalOf(last - 1), rates.get(history.weeks[last - 1].date)!, 2)
    switchTo('USD')
    await waitFor(() => expect(hero.invest?.ccy).toBe('USD'))
    const table = await screen.findByRole('table', { name: 'Changes by asset class' })
    const total = within(table).getByRole('rowheader', { name: 'Invest portfolio' }).parentElement!
    const cells = within(total).getAllByRole('cell')
    expect(cells[5].textContent).toBe(formatMoney(latestUsd, 'USD', { digits: 0 }))
    // The week change is the difference of the two converted values, not the converted difference.
    expect(cells[0].textContent).toContain(formatMoney(decimalSub(latestUsd, previousUsd), 'USD', { digits: 0, signed: true }))
    // The hero series is converted point by point too.
    const points = await mockApi.historyInvestPortfolio()
    const newest = points[points.length - 1]
    expect(hero.invest!.data[hero.invest!.data.length - 1].value).toBe(Number(divideDecimal(newest.value_base, rates.get(newest.date)!, 2)))
  })
})

describe('a week without a rate', () => {
  it('shows every Invest card in RUB with a notice, never a base value as if converted', async () => {
    const full = await mockApi.historyInvestByAsset()
    const extra = { snapshot_id: 999, date: '2026-11-21', assets: full.weeks[full.weeks.length - 1].assets }
    vi.spyOn(mockApi, 'historyInvestByAsset').mockResolvedValue({ ...full, weeks: [...full.weeks, extra] })
    await renderInvest()
    switchTo('USD')
    expect(await screen.findByText(/There are no USD rates for these weeks, so amounts are shown in RUB/)).toBeTruthy()
    const table = await screen.findByRole('table', { name: 'Changes by asset class' })
    const total = within(table).getByRole('rowheader', { name: 'Invest portfolio' }).parentElement!
    expect(within(total).getAllByRole('cell')[0].textContent).not.toContain('$')
    expect(hero.invest!.ccy).toBe('RUB')
  })
})

describe('Invest share of net worth', () => {
  const shareText = () => screen.getByText(/% of net worth$/).textContent
  it('is the same in RUB and USD, because it is computed from base values and not from converted ones', async () => {
    await renderInvest()
    const rub = shareText()
    expect(rub).toMatch(/^\d+\.\d% of net worth$/)
    // The share's change in percentage points is not shown.
    expect(screen.queryByText(/ pp$/)).toBeNull()
    switchTo('USD')
    await waitFor(() => expect(hero.invest?.ccy).toBe('USD'))
    expect(shareText()).toBe(rub)
  })

  it('is left out of the hero when net worth is not positive', async () => {
    const list = await mockApi.snapshots()
    vi.spyOn(mockApi, 'snapshots').mockResolvedValue(list.map((s) => ({ ...s, totals: { ...s.totals, net_worth_base: '0.0000' } })))
    await renderInvest()
    expect(screen.queryByText(/% of net worth$/)).toBeNull()
  })
})
