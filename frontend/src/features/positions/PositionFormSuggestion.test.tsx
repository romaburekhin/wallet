import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay, setMockMarketDown } from '@/api/mocks'
import { PositionDialog } from './PositionForm'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderAdd(defaultClass: 'share' | 'bond' | 'crypto' | 'fund' = 'share') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <PositionDialog open editing={undefined} defaultClass={defaultClass} onClose={vi.fn()} />
    </QueryClientProvider>,
  )
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement).value

/** Opens "Create a new instrument" for the class and types a ticker. */
async function newInstrument(ticker: string, ccy?: string) {
  const instrument = await screen.findByLabelText('Instrument')
  await waitFor(() => expect(screen.getAllByRole('option', { name: /,|Index fund/ }).length).toBeGreaterThan(0))
  fireEvent.change(instrument, { target: { value: 'new' } })
  if (ccy) await waitFor(() => expect(screen.getByRole('option', { name: ccy })).toBeTruthy())
  if (ccy) type('Currency', ccy)
  type('Ticker', ticker)
}

describe('Find price source button', () => {
  it('fills the source, the id and the face value and shows the reason; all stay editable', async () => {
    renderAdd('bond')
    await newInstrument('CORPB30')
    const button = screen.getByRole('button', { name: 'Find price source' })
    fireEvent.click(button)
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Found on MOEX as Corporate bond 2030.')
    expect(value('Price source')).toBe('moex')
    expect(value('MOEX security id')).toBe('CORPB30')
    expect(value('Face value (optional)')).toBe('1000')
    type('MOEX security id', 'CORPB31')
    expect(value('MOEX security id')).toBe('CORPB31')
  })

  it('sends the ticker, ISIN, currency and class, and the external id for crypto', async () => {
    renderAdd('crypto')
    const spy = vi.spyOn(mockApi, 'suggestPriceSource')
    await newInstrument('BTC')
    fireEvent.change(screen.getByLabelText('Price source'), { target: { value: 'coingecko' } })
    type('CoinGecko coin id', 'bitcoin')
    fireEvent.click(screen.getByRole('button', { name: 'Find price source' }))
    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(spy).toHaveBeenLastCalledWith({ asset_class: 'crypto', ticker: 'BTC', isin: null, ccy: expect.any(String), external_id: 'bitcoin' })
    expect(await screen.findByText('Found on CoinGecko as bitcoin.')).toBeTruthy()
  })

  it('is disabled until there is a ticker', async () => {
    renderAdd('fund')
    await newInstrument('')
    expect((screen.getByRole('button', { name: 'Find price source' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the market-down message on a 502 and keeps the form as it was', async () => {
    renderAdd('share')
    await newInstrument('LBNK')
    setMockMarketDown(true)
    fireEvent.click(screen.getByRole('button', { name: 'Find price source' }))
    expect((await screen.findByRole('alert')).textContent).toBe('The market source is not answering, try again later.')
    expect(value('Price source')).toBe('manual')
  })
})

describe('automatic suggestion for a new instrument', () => {
  it('runs once after the ticker is typed and fills a RUB share from MOEX', async () => {
    renderAdd('share')
    const spy = vi.spyOn(mockApi, 'suggestPriceSource')
    await newInstrument('LBNK', 'RUB')
    expect(spy).not.toHaveBeenCalled() // debounced
    await waitFor(() => expect(value('Price source')).toBe('moex'), { timeout: 3000 })
    expect(value('MOEX security id')).toBe('LBNK')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toContain('Found on MOEX')
  })

  it('suggests Yahoo with the ticker for a USD share', async () => {
    renderAdd('share')
    await newInstrument('ABCD', 'USD')
    await waitFor(() => expect(value('Price source')).toBe('yahoo'), { timeout: 3000 })
    expect(value('Yahoo ticker')).toBe('ABCD')
  })

  it('leaves a source the person already chose alone', async () => {
    renderAdd('share')
    const spy = vi.spyOn(mockApi, 'suggestPriceSource')
    const instrument = await screen.findByLabelText('Instrument')
    await waitFor(() => expect(screen.getAllByRole('option', { name: /,/ }).length).toBeGreaterThan(0))
    fireEvent.change(instrument, { target: { value: 'new' } })
    fireEvent.change(screen.getByLabelText('Price source'), { target: { value: 'manual' } })
    type('Ticker', 'LBNK')
    await new Promise((r) => setTimeout(r, 900))
    expect(spy).not.toHaveBeenCalled()
    expect(value('Price source')).toBe('manual')
  })

  it('does not run when an existing instrument is selected', async () => {
    renderAdd('share')
    const spy = vi.spyOn(mockApi, 'suggestPriceSource')
    const instrument = await screen.findByLabelText('Instrument')
    await waitFor(() => expect(screen.getAllByRole('option', { name: /,/ }).length).toBeGreaterThan(0))
    fireEvent.change(instrument, { target: { value: '1' } })
    await new Promise((r) => setTimeout(r, 900))
    expect(spy).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Find price source' })).toBeNull()
  })

  it('does not run once the class has no market price, even with a ticker typed before', async () => {
    renderAdd('share')
    const spy = vi.spyOn(mockApi, 'suggestPriceSource')
    await newInstrument('LBNK')
    fireEvent.change(screen.getByLabelText('Asset class'), { target: { value: 'bank_cash' } })
    await new Promise((r) => setTimeout(r, 900))
    expect(spy).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Ticker')).toBeNull()
  })

  it('runs again when the ISIN is typed after the ticker', async () => {
    renderAdd('bond')
    const spy = vi.spyOn(mockApi, 'suggestPriceSource')
    await newInstrument('NEWBOND')
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1), { timeout: 3000 })
    expect(value('Price source')).toBe('manual')
    type('ISIN (optional)', 'XX0000000030')
    await waitFor(() => expect(value('Price source')).toBe('moex'), { timeout: 3000 })
    expect(value('MOEX security id')).toBe('XX0000000030')
    expect(value('Face value (optional)')).toBe('1000')
  })

  it('drops an answer that arrives after the inputs changed', async () => {
    renderAdd('share')
    setMockDelay(400)
    const spy = vi.spyOn(mockApi, 'suggestPriceSource')
    await newInstrument('LBNK')
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1), { timeout: 3000 })
    type('Ticker', 'ZZZZ') // the LBNK answer is now stale
    await new Promise((r) => setTimeout(r, 500))
    expect(value('Price source')).toBe('manual')
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2), { timeout: 3000 })
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('does not list'), { timeout: 3000 })
    expect(value('Price source')).toBe('manual')
  })

  it('does not overwrite a face value the person typed', async () => {
    renderAdd('bond')
    await newInstrument('CORPB30')
    fireEvent.change(screen.getByLabelText('Face value (optional)'), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find price source' }))
    await waitFor(() => expect(value('Price source')).toBe('moex'))
    expect(value('Face value (optional)')).toBe('500')
  })
})

describe('Find price source on an existing bond', () => {
  it('fills the face value and saves it with the instrument', async () => {
    const instrument = await mockApi.createInstrument({ asset_class: 'bond', ticker: 'CORPB30', name: 'Corporate bond 2030', ccy: 'RUB', price_source: 'manual' })
    const position = await mockApi.createPosition({ name: 'Corporate bond', asset_class: 'bond', ccy: 'RUB', instrument_id: instrument.id, return_pct: 100 })
    const onClose = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
    render(
      <QueryClientProvider client={client}>
        <PositionDialog open editing={position} onClose={onClose} />
      </QueryClientProvider>,
    )
    await screen.findByLabelText('Face value (optional)')
    expect(value('Face value (optional)')).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Find price source' }))
    await waitFor(() => expect(value('Face value (optional)')).toBe('1000'))
    expect(value('MOEX security id')).toBe('CORPB30')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    const saved = (await mockApi.instruments('bond')).find((i) => i.id === instrument.id)!
    expect(saved).toMatchObject({ price_source: 'moex', external_id: 'CORPB30', face_value: '1000.0000' })
  })
})
