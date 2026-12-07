import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { compareDecimal, decimalAdd, decimalSub, formatNumber, percentOf } from '@/lib/money'
import { mockApi, resetMockState, setMockCbrDown, setMockDelay } from '@/api/mocks'
import { RatesStep } from './RatesStep'

const DATE = '2026-11-21'
const USED = ['RUB', 'USD', 'EUR', 'CNY', 'RSD', 'CAD']

beforeEach(async () => {
  setMockDelay(0)
  resetMockState()
  await mockApi.createSnapshot({ date: DATE })
})
afterEach(cleanup)

function renderRates(used: string[] | null = USED) {
  const onNext = vi.fn()
  const onBlockedChange = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <RatesStep date={DATE} previousDate="2026-11-14" usedCurrencies={used ?? undefined} onNext={onNext} onBlockedChange={onBlockedChange} registerCommitAll={() => undefined} />
    </QueryClientProvider>,
  )
  return { onNext, onBlockedChange }
}

const rate = async (ccy: string) => (await mockApi.fxRates(DATE)).find((r) => r.ccy === ccy)?.rate_to_base
const input = async (ccy: string) => (await screen.findByLabelText(`${ccy} rate`)) as HTMLInputElement
const continueButton = () => screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement

describe('RatesStep', () => {
  it('shows last week next to each rate', async () => {
    renderRates()
    await input('USD')
    const previous = (await mockApi.fxRates('2026-11-14')).find((r) => r.ccy === 'USD')!.rate_to_base
    const row = screen.getByText('USD').closest('tr')!
    expect(row.textContent).toContain(formatNumber(previous, 8))
    expect(formatNumber(previous, 8)).not.toBe('')
  })

  it('shows the change against last week, signed, with the percent', async () => {
    renderRates()
    await input('USD')
    const previous = (await mockApi.fxRates('2026-11-14')).find((r) => r.ccy === 'USD')!.rate_to_base
    const usd = await input('USD')
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: decimalAdd(previous, '1') } })
    fireEvent.blur(usd)
    const row = screen.getByText('USD').closest('tr')!
    const percent = formatNumber(percentOf('1', previous, 4), 2)
    await waitFor(() => expect(within(row).getByTestId('rate-change').textContent).toBe(`+1+${percent}%`))
    expect(within(row).getByTestId('rate-change').className).toContain('text-positive')
  })

  it('shows a fall without a plus, in red', async () => {
    renderRates()
    const previous = (await mockApi.fxRates('2026-11-14')).find((r) => r.ccy === 'EUR')!.rate_to_base
    const eur = await input('EUR')
    fireEvent.focus(eur)
    fireEvent.change(eur, { target: { value: decimalSub(previous, '2') } })
    fireEvent.blur(eur)
    const row = screen.getByText('EUR').closest('tr')!
    const percent = formatNumber(percentOf('-2', previous, 4), 2)
    await waitFor(() => expect(within(row).getByTestId('rate-change').textContent).toBe(`-2${percent}%`))
    expect(within(row).getByTestId('rate-change').className).toContain('text-negative')
  })

  it('shows a dash for a currency with no rate this week yet', async () => {
    renderRates([...USED, 'GBP'])
    await input('GBP')
    const row = screen.getByText('GBP').closest('tr')!
    expect(within(row).queryByTestId('rate-change')).toBeNull()
    expect(row.textContent).toContain('—')
  })

  it('lists CNY, USD and EUR first, then the other currencies A-Z, a missing one included', async () => {
    renderRates([...USED, 'GBP'])
    await input('GBP')
    const order = screen.getAllByLabelText(/ rate$/).map((e) => e.getAttribute('aria-label')!.split(' ')[0])
    expect(order.slice(0, 3)).toEqual(['CNY', 'USD', 'EUR'])
    expect(order.slice(3)).toEqual([...order.slice(3)].sort())
    expect(order).toContain('GBP')
  })

  it('rounds a tiny move up to +0.01% instead of showing 0%', async () => {
    renderRates()
    const previous = (await mockApi.fxRates('2026-11-14')).find((r) => r.ccy === 'USD')!.rate_to_base
    const usd = await input('USD')
    fireEvent.focus(usd)
    // +0.005 on a rate of about 90 is about 0.0056%: truncated to two digits it would read 0%.
    expect(compareDecimal(previous, '50')).toBeGreaterThan(0)
    fireEvent.change(usd, { target: { value: decimalAdd(previous, '0.005') } })
    fireEvent.blur(usd)
    const row = screen.getByText('USD').closest('tr')!
    await waitFor(() => expect(within(row).getByTestId('rate-change').textContent).toMatch(/\+0\.01%$/))
  })

  it('a rejected paste clears when the field is left with nothing typed', async () => {
    renderRates()
    const usd = await input('USD')
    const e = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { getData: () => string } }
    e.clipboardData = { getData: () => '90\n91' }
    usd.dispatchEvent(e)
    await waitFor(() => expect(usd.getAttribute('aria-invalid')).toBe('true'))
    fireEvent.blur(usd)
    await waitFor(() => expect(usd.getAttribute('aria-invalid')).toBeNull())
  })

  it('saves a rate when its field loses focus', async () => {
    renderRates()
    const usd = await input('USD')
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: '88,25' } })
    fireEvent.blur(usd)
    await waitFor(async () => expect(await rate('USD')).toBe('88.25000000'))
  })

  it('reports the step as blocked while a rate is unsaved or invalid, and lets go after it is fixed', async () => {
    const { onNext, onBlockedChange } = renderRates()
    const usd = await input('USD')
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: 'abc' } })
    expect(onBlockedChange).toHaveBeenLastCalledWith(true, false) // typed, not saved yet
    fireEvent.blur(usd)
    await waitFor(() => expect(usd.getAttribute('aria-invalid')).toBe('true'))
    expect(onBlockedChange).toHaveBeenLastCalledWith(true, true) // invalid: a problem the user must fix

    fireEvent.click(continueButton())
    await new Promise((r) => setTimeout(r, 20))
    expect(onNext).not.toHaveBeenCalled() // an invalid rate holds the step

    fireEvent.change(usd, { target: { value: '90,5' } })
    fireEvent.blur(usd)
    await waitFor(() => expect(onBlockedChange).toHaveBeenLastCalledWith(false, false))
    fireEvent.click(continueButton())
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1))
  })

  it('one click on Continue right after typing saves the rate and moves on', async () => {
    const { onNext } = renderRates()
    const eur = await input('EUR')
    fireEvent.focus(eur)
    fireEvent.change(eur, { target: { value: '99.5' } })
    fireEvent.blur(eur) // what a real click does first
    fireEvent.click(continueButton()) // no second click
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1))
    expect(await rate('EUR')).toBe('99.50000000')
  })

  it('a currency used by an active position but without a rate blocks Continue until it is entered', async () => {
    const { onNext } = renderRates([...USED, 'GBP'])
    const gbp = await input('GBP')
    expect(continueButton().disabled).toBe(true)
    expect(screen.getByText(/Enter a rate for GBP/)).toBeTruthy()

    fireEvent.focus(gbp)
    fireEvent.change(gbp, { target: { value: '105' } })
    expect(continueButton().disabled).toBe(false)
    fireEvent.blur(gbp)
    fireEvent.click(continueButton())
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1))
    expect(await rate('GBP')).toBe('105.00000000')
  })

  it('keeps Continue disabled until the used currencies are known', async () => {
    renderRates(null)
    await input('USD')
    expect(continueButton().disabled).toBe(true)
  })

  it('shows a source badge per rate', async () => {
    renderRates()
    await input('USD')
    expect(within(screen.getByText('USD').closest('tr')!).getByText('manual')).toBeTruthy()
  })

  it('Refresh from CBR replaces the rates, marks them CBR and keeps manual editing possible', async () => {
    renderRates()
    const usd = await input('USD')
    const before = usd.value
    fireEvent.click(screen.getByRole('button', { name: 'Refresh from CBR' }))
    await screen.findByText(/Rates updated from the Central Bank/)
    await waitFor(() => expect(within(screen.getByText('USD').closest('tr')!).getByText('CBR')).toBeTruthy())
    expect((await mockApi.fxRates(DATE)).every((r) => r.source === 'cbr')).toBe(true)
    expect(((await input('USD')) as HTMLInputElement).value).not.toBe(before)

    const field = await input('USD')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: '77.5' } })
    fireEvent.blur(field)
    await waitFor(async () => expect(await rate('USD')).toBe('77.50000000'))
    await waitFor(() => expect(within(screen.getByText('USD').closest('tr')!).getByText('manual')).toBeTruthy())
  })

  it('on a 502 explains it and leaves the rates as they were', async () => {
    renderRates()
    const usd = await input('USD')
    const before = await mockApi.fxRates(DATE)
    setMockCbrDown(true)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh from CBR' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't reach the Central Bank; rates were left as they were.")
    expect(alert.textContent).toContain('Server said: The Central Bank could not be reached')
    expect(await mockApi.fxRates(DATE)).toEqual(before)
    expect(usd.value).not.toBe('')
    // Trying again after the CBR is back works.
    setMockCbrDown(false)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh from CBR' }))
    await screen.findByText(/Rates updated from the Central Bank/)
  })

  it('does not refresh over a rate that is typed but not saved: the button waits', async () => {
    renderRates()
    const usd = await input('USD')
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: '12' } })
    expect((screen.getByRole('button', { name: 'Refresh from CBR' }) as HTMLButtonElement).disabled).toBe(true)
    expect(usd.value).toBe('12')
  })

  it('a rate re-typed after a save and a refresh is sent again (the refresh changed the baseline)', async () => {
    renderRates()
    const usd = await input('USD')
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: '88.25' } })
    fireEvent.blur(usd)
    await waitFor(async () => expect(await rate('USD')).toBe('88.25000000'))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Refresh from CBR' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh from CBR' }))
    await screen.findByText(/Rates updated from the Central Bank/)
    expect(await rate('USD')).not.toBe('88.25000000')
    await waitFor(() => expect(((screen.getByLabelText('USD rate')) as HTMLInputElement).value).not.toBe('88.25'))

    const again = screen.getByLabelText('USD rate') as HTMLInputElement
    fireEvent.focus(again)
    fireEvent.change(again, { target: { value: '88.25' } })
    fireEvent.blur(again)
    await waitFor(async () => expect(await rate('USD')).toBe('88.25000000'))
  })
})
