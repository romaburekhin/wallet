import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { ChartTooltip } from '@/components/charts/charts'
import { decimalSub, divideDecimal, formatMoney } from '@/lib/money'
import { loadDisplayCcy, rateByDate } from '@/lib/displayCurrency'
import { MemoryRouter } from 'react-router-dom'
import { DashboardPage } from './DashboardPage'

type Point = components['schemas']['FxRatePoint']

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
  window.localStorage.clear()
})

function renderDashboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><DashboardPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const finals = async () => (await mockApi.snapshots()).filter((s) => s.status === 'final') // newest first

/** A series with the given rate per final date; every other date gets 100. */
async function seriesWith(rates: Record<string, { rate: string; rateDate?: string }>): Promise<Point[]> {
  const all = await mockApi.snapshots()
  return all
    .map((s) => ({ date: s.date, rate_to_base: rates[s.date]?.rate ?? '100.00000000', rate_date: rates[s.date]?.rateDate ?? s.date, source: 'cbr' as const }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

const switchTo = (c: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Display currency' })).getByRole('button', { name: c }))

describe('divideDecimal', () => {
  it('rounds half up to 2 places, exactly', () => {
    expect(divideDecimal('1', '3')).toBe('0.33')
    expect(divideDecimal('2', '3')).toBe('0.67')
    expect(divideDecimal('0.005', '1')).toBe('0.01')
    expect(divideDecimal('0.0049', '1')).toBe('0.00')
    expect(divideDecimal('-0.005', '1')).toBe('-0.01') // ties go away from zero
    expect(divideDecimal('-1', '3')).toBe('-0.33')
    expect(divideDecimal('1', '-3')).toBe('-0.33')
    expect(divideDecimal('12345678.5000', '90.12345678')).toBe('136986.30')
    expect(divideDecimal('123456789012345678.99', '1')).toBe('123456789012345678.99') // beyond float precision
    expect(divideDecimal('10', '4', 0)).toBe('3') // 2.5 rounds up
    expect(divideDecimal('-0.001', '1')).toBe('0.00') // no negative zero
  })

  it('refuses to divide by zero', () => {
    expect(() => divideDecimal('1', '0')).toThrow()
  })
})

describe('display currency choice', () => {
  it('defaults to RUB, accepts only the three currencies, and survives blocked storage', () => {
    expect(loadDisplayCcy()).toBe('RUB')
    window.localStorage.setItem('wallet.displayCurrency', 'EUR')
    expect(loadDisplayCcy()).toBe('EUR')
    window.localStorage.setItem('wallet.displayCurrency', 'GBP')
    expect(loadDisplayCcy()).toBe('RUB')
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(loadDisplayCcy()).toBe('RUB')
  })

  it('joins series points by date and marks a point whose rate belongs to another date', () => {
    const map = rateByDate([
      { date: '2026-11-14', rate_to_base: '90.00000000', rate_date: '2026-11-14', source: 'cbr' },
      { date: '2026-11-21', rate_to_base: '91.00000000', rate_date: '2026-11-20', source: 'cbr' },
    ])
    expect(map.get('2026-11-14')).toMatchObject({ approximate: false })
    expect(map.get('2026-11-21')).toMatchObject({ approximate: true, rateDate: '2026-11-20', rate: '91.00000000' })
  })
})

describe('dashboard in USD and EUR', () => {
  it('offers exactly RUB, USD and EUR, RUB first, and remembers the choice', async () => {
    renderDashboard()
    await screen.findByText(/As of /)
    const group = within(screen.getByRole('group', { name: 'Display currency' }))
    expect(group.getAllByRole('button').map((b) => b.textContent)).toEqual(['RUB', 'USD', 'EUR'])
    expect(group.getByRole('button', { name: 'RUB' }).getAttribute('aria-pressed')).toBe('true')
    switchTo('EUR')
    expect(window.localStorage.getItem('wallet.displayCurrency')).toBe('EUR')
    cleanup()
    renderDashboard() // a fresh page opens in the remembered currency
    await screen.findByText(/As of /)
    expect(within(screen.getByRole('group', { name: 'Display currency' })).getByRole('button', { name: 'EUR' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('converts each week at its own date rate and computes the delta from the two converted values', async () => {
    const [latest, previous] = await finals()
    vi.spyOn(mockApi, 'fxSeries').mockResolvedValue(await seriesWith({ [latest.date]: { rate: '80.00000000' }, [previous.date]: { rate: '125.50000000' } }))
    renderDashboard()
    await screen.findByText(/As of /)
    switchTo('USD')
    const nowUsd = divideDecimal(latest.totals.net_worth_base, '80.00000000')
    const beforeUsd = divideDecimal(previous.totals.net_worth_base, '125.50000000')
    await screen.findAllByText(formatMoney(nowUsd, 'USD', { digits: 0 }))
    expect(screen.queryByText(/includes liabilities/)).toBeNull()
    // Delta of the converted values (not the RUB delta converted at one rate).
    const delta = formatMoney(decimalSub(nowUsd, beforeUsd), 'USD', { digits: 0, signed: true })
    expect(screen.getByRole('rowheader', { name: 'Week' }).closest('tr')!.textContent).toContain(delta)
    const wrong = formatMoney(divideDecimal(decimalSub(latest.totals.net_worth_base, previous.totals.net_worth_base), '80.00000000'), 'USD', { digits: 0, signed: true })
    expect(wrong).not.toBe(delta)
    // The legend toggle and the amounts of the chart follow the currency.
    expect(screen.getByRole('button', { name: 'Show in USD' })).toBeTruthy()
    // Everything follows the currency except the plan card, which is always in rubles.
    expect(screen.queryAllByText(/₽/).filter((el) => !el.closest('section')?.textContent?.startsWith('Plan '))).toEqual([])
  })

  it('converts the breakdowns at the latest week rate', async () => {
    const [latest] = await finals()
    vi.spyOn(mockApi, 'fxSeries').mockResolvedValue(await seriesWith({ [latest.date]: { rate: '50.00000000' } }))
    renderDashboard()
    await screen.findByText(/As of /)
    switchTo('EUR')
    const detail = await mockApi.snapshot(latest.id)
    const biggest = detail.by_asset_class.filter((c) => c.asset_class !== 'liability').sort((a, b) => Number(b.value_base) - Number(a.value_base))[0]
    const shown = formatMoney(divideDecimal(biggest.value_base, '50.00000000'), 'EUR', { digits: 0 })
    await waitFor(() => expect(screen.getAllByText((_, el) => el?.tagName === 'SPAN' && (el.textContent ?? '').startsWith(shown)).length).toBeGreaterThan(0))
  })

  it('falls back to RUB with a notice when the series fails', async () => {
    vi.spyOn(mockApi, 'fxSeries').mockRejectedValue(new ApiError(502, { detail: 'down' }))
    const [latest] = await finals()
    renderDashboard()
    await screen.findByText(/As of /)
    switchTo('USD')
    expect(await screen.findByText(/Could not load USD rates, so amounts are shown in RUB/)).toBeTruthy()
    expect(screen.getAllByText(formatMoney(latest.totals.net_worth_base, 'RUB', { digits: 0 })).length).toBeGreaterThan(0) // the hero and the Net worth rows
    expect(screen.getByRole('button', { name: 'Show in rubles' })).toBeTruthy()
  })

  it('shows RUB with a notice while the rates load', async () => {
    let release: (p: Point[]) => void = () => {}
    vi.spyOn(mockApi, 'fxSeries').mockReturnValue(new Promise((r) => (release = r)))
    const [latest] = await finals()
    renderDashboard()
    await screen.findByText(/As of /)
    switchTo('USD')
    expect(await screen.findByText(/Loading USD rates/)).toBeTruthy()
    expect(screen.getAllByText(formatMoney(latest.totals.net_worth_base, 'RUB', { digits: 0 })).length).toBeGreaterThan(0) // the hero and the Net worth rows
    release(await seriesWith({}))
    await waitFor(() => expect(screen.queryByText(/Loading USD rates/)).toBeNull())
  })

  it('treats an empty series, or one that misses a week, as unavailable', async () => {
    const spy = vi.spyOn(mockApi, 'fxSeries').mockResolvedValue([])
    renderDashboard()
    await screen.findByText(/As of /)
    switchTo('USD')
    expect(await screen.findByText(/There are no USD rates for these weeks/)).toBeTruthy()
    const [latest] = await finals()
    spy.mockResolvedValue((await seriesWith({})).filter((p) => p.date !== latest.date))
    switchTo('EUR')
    expect(await screen.findByText(/There are no EUR rates for these weeks/)).toBeTruthy()
  })

  it('joins by date, not by position: extra draft points in the series change nothing', async () => {
    const [latest, previous] = await finals()
    const series = await seriesWith({ [latest.date]: { rate: '80.00000000' }, [previous.date]: { rate: '125.50000000' } })
    vi.spyOn(mockApi, 'fxSeries').mockResolvedValue([{ date: '2099-01-01', rate_to_base: '1.00000000', rate_date: '2099-01-01', source: 'cbr' }, ...series])
    renderDashboard()
    await screen.findByText(/As of /)
    switchTo('USD')
    await screen.findAllByText(formatMoney(divideDecimal(latest.totals.net_worth_base, '80.00000000'), 'USD', { digits: 0 }))
  })

  it('marks the current week approximate when its rate belongs to another date', async () => {
    const [latest] = await finals()
    vi.spyOn(mockApi, 'fxSeries').mockResolvedValue(await seriesWith({ [latest.date]: { rate: '80.00000000', rateDate: '2026-11-10' } }))
    renderDashboard()
    await screen.findByText(/As of /)
    expect(screen.queryByLabelText(/Approximate/)).toBeNull() // RUB: nothing approximate
    switchTo('USD')
    const mark = await screen.findByLabelText('Approximate: converted at the Nov 10, 2026 rate')
    expect(mark.textContent).toContain('≈')
  })
})

describe('coverage of the class history', () => {
  it('falls back to RUB with a notice when a history date is missing from the series', async () => {
    const history = await mockApi.historyByAssetClass()
    vi.spyOn(mockApi, 'historyByAssetClass').mockResolvedValue([...history, { snapshot_id: 999, date: '2020-01-04', by_asset_class: [{ asset_class: 'bank_cash', value_base: '1.0000' }] }])
    renderDashboard()
    await screen.findByText(/As of /)
    switchTo('USD')
    expect(await screen.findByText(/There are no USD rates for these weeks/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show in rubles' })).toBeTruthy()
  })
})

describe('chart tooltip for approximate weeks', () => {
  const payload = [{ name: 'Net worth', value: 1000, color: 'red' }]

  it('says which rate an approximate week was converted at', () => {
    render(<ChartTooltip active payload={payload} label="2026-11-14" approx={{ '2026-11-14': '2026-11-10' }} />)
    expect(screen.getByText(/Converted at the Nov 10, 2026 rate/)).toBeTruthy()
  })

  it('adds no note for an exact week', () => {
    render(<ChartTooltip active payload={payload} label="2026-11-07" approx={{ '2026-11-14': '2026-11-10' }} />)
    expect(screen.queryByText(/Converted at/)).toBeNull()
  })
})
