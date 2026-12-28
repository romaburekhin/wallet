import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'
import { priceOriginText } from '@/lib/labels'
import { mockApi, resetMockState, setMockDelay, setMockPriceFailures } from '@/api/mocks'
import { CheckInPage } from './CheckInPage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(async () => {
  setMockDelay(0)
  resetMockState()
  // The mock bonds that only show date states (no history) would change the row counts below.
  for (const id of [18, 19, 20]) await mockApi.updatePosition(id, { is_active: false })
})

function renderApp(step = 'shares') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: [`/check-in?step=${step}`] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

// A Saturday: the quotes are the Friday's, Nov 20.
async function withDraft(step = 'shares', waitFor = 'Large Bank shares: price') {
  await mockApi.createSnapshot({ date: '2026-11-21' })
  renderApp(step)
  await screen.findByLabelText(waitFor)
}

/** Moves to another step through the stepper. */
async function goStep(label: string, waitFor: string) {
  fireEvent.click(within(screen.getByRole('list', { name: 'Check-in steps' })).getByRole('button', { name: new RegExp(label) }))
  await screen.findByLabelText(waitFor)
}

const EXTERNAL_ID = /^(MOEX security id|CoinGecko coin id|Yahoo ticker|External id)$/
const draftDetail = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const itemOf = async (positionId: number) => (await draftDetail()).items.find((i) => i.position_id === positionId)!
const refreshButton = () => screen.getByRole('button', { name: /^Refresh/ }) as HTMLButtonElement
const priceInput = (name: string) => screen.getByLabelText(`${name}: price`) as HTMLInputElement

function typePrice(name: string, text: string) {
  const input = priceInput(name)
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: text } })
  fireEvent.blur(input)
}

/** A gate: `wait()` resolves once `release()` is called. */
function hold() {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  return { wait: () => gate, release: () => release() }
}

describe('refresh prices', () => {
  it('refresh fills prices and shows the summary', async () => {
    await withDraft()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText('Updated 4 · 1 without a source · 1 failed')).toBeTruthy()
    await waitFor(() => expect(priceInput('Large Bank shares').value).toBe('321.5'))
    expect(priceInput('Search Corp shares').value.replace(/\D/g, '')).toBe('4700')
    // Failed and no-source rows keep their price.
    expect((await itemOf(16)).price_origin).toBe('carried')
    expect((await itemOf(14)).price_origin).toBe('carried')
    expect(refreshButton().textContent).toContain('Refresh prices')
  })

  it('refresh flushes typed edits first', async () => {
    await withDraft()
    const order: string[] = []
    const upsert = mockApi.upsertItems.bind(mockApi)
    const refresh = mockApi.refreshPrices.bind(mockApi)
    vi.spyOn(mockApi, 'upsertItems').mockImplementation((id, items) => {
      order.push('upsert')
      return upsert(id, items)
    })
    vi.spyOn(mockApi, 'refreshPrices').mockImplementation((id, body) => {
      order.push('refresh')
      return refresh(id, body)
    })
    // Typed and committed, but the 350 ms save debounce has not fired yet.
    typePrice('Large Bank shares', '290')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText(/kept 1 typed by hand/)).toBeTruthy()
    expect(order).toEqual(['upsert', 'refresh'])
    const row = await itemOf(11)
    expect(row.price).toBe('290.00000000')
    expect(row.price_origin).toBe('manual')
    // The other rows were filled.
    expect((await itemOf(12)).price_origin).toBe('moex')
  })

  it('shows origin labels', async () => {
    await withDraft()
    // A fresh draft carries last week's prices.
    expect((await screen.findAllByText('last week')).length).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await screen.findByText(/^Updated/)
    // The quote is a day older than the week: only the source shows, the full text is for the tooltip and screen readers.
    expect((await screen.findAllByText('MOEX')).length).toBe(2)
    expect(screen.getAllByText('MOEX · Nov 20').length).toBe(2)
    typePrice('Search Corp shares', '4800')
    expect(await screen.findByText('manual')).toBeTruthy()
    await goStep('Bonds', 'Eurobond 2027: price')
    expect(screen.getByText('face value')).toBeTruthy()
    // The manual-source bond still carries last week's price.
    expect(screen.getAllByText('last week').length).toBe(1)
    await goStep('Crypto', 'Bitcoin: price')
    // The rate-limited crypto row too.
    expect(screen.getAllByText('last week').length).toBe(1)
  })

  it('shows the Yahoo and CoinGecko labels', async () => {
    setMockPriceFailures([])
    await mockApi.updateInstrument(2, { price_source: 'yahoo', external_id: 'SRCH' })
    await withDraft()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText('Yahoo')).toBeTruthy()
    await goStep('Crypto', 'Bitcoin: price')
    expect(screen.getByText('CoinGecko')).toBeTruthy()
  })

  it('adds the date to the label only when the quote is more than 3 days older than the week', () => {
    expect(priceOriginText('moex', '2026-11-20', '2026-11-21')).toBe('MOEX')
    expect(priceOriginText('moex', '2026-11-18', '2026-11-21')).toBe('MOEX')
    expect(priceOriginText('coingecko', '2026-11-17', '2026-11-21')).toBe('CoinGecko · Nov 17')
    expect(priceOriginText('yahoo', '2026-11-20', '2026-11-21', true)).toBe('Yahoo · Nov 20')
    expect(priceOriginText('face_value', '2026-11-01', '2026-11-21')).toBe('face value')
    expect(priceOriginText('carried', null, '2026-11-21')).toBe('last week')
    expect(priceOriginText(null, null, '2026-11-21')).toBeNull()
  })

  it('points the price input at its origin label', async () => {
    await withDraft()
    const input = priceInput('Large Bank shares')
    const label = document.getElementById(input.getAttribute('aria-describedby')!)!
    expect(label.textContent).toContain('last week')
  })

  it('use auto price refreshes one row and moves focus to its price', async () => {
    await withDraft()
    typePrice('Search Corp shares', '4800')
    await screen.findByText('manual')
    await waitFor(async () => expect((await itemOf(12)).price_origin).toBe('manual'))
    const spy = vi.spyOn(mockApi, 'refreshPrices')
    const button = screen.getByRole('button', { name: 'Use auto price for Search Corp shares' })
    expect(button.getAttribute('title')).toBe('Use auto price')
    fireEvent.click(button)
    await waitFor(async () => expect((await itemOf(12)).price_origin).toBe('moex'))
    expect(spy).toHaveBeenCalledWith(expect.any(Number), { position_ids: [12] })
    // Only that row was touched.
    expect((await itemOf(11)).price_origin).toBe('carried')
    expect(priceInput('Search Corp shares').value.replace(/\D/g, '')).toBe('4700')
    expect(screen.queryByRole('button', { name: 'Use auto price for Search Corp shares' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(priceInput('Search Corp shares')))
  })

  it('offers use auto price only where there is a source', async () => {
    await withDraft('bonds', 'Eurobond 2027: price')
    typePrice('Eurobond 2027', '95')
    await screen.findByText('manual')
    expect(screen.queryByRole('button', { name: /Use auto price/ })).toBeNull()
  })

  it('failed and no-source rows are listed, and a row leaves the list once its price is typed', async () => {
    await withDraft()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    const list = await screen.findByRole('list', { name: 'Rows without a new price' })
    const items = within(list).getAllByRole('listitem').map((li) => li.textContent)
    // The refresh covers every security: rows of other steps are named with their class.
    // Failures first, then rows without a source; a reason with one row stays one line.
    expect(items).toEqual(['Bitcoin (Crypto) — CoinGecko: rate limited, try again in a minute', 'Eurobond 2027 (Bonds) — The price source is manual'])
    await goStep('Crypto', 'Bitcoin: price')
    typePrice('Bitcoin', '100000')
    await goStep('Shares', 'Large Bank shares: price')
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Rows without a new price' })).getAllByRole('listitem').length).toBe(1))
  })

  it('a second refresh retries the failed row and drops it from the list', async () => {
    await withDraft()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await screen.findByText(/1 failed/)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.queryByText(/failed/)).toBeNull())
    expect(screen.getByText('Updated 1 · 1 without a source')).toBeTruthy()
    expect((await itemOf(16)).price_origin).toBe('coingecko')
  })

  it('says so when nothing changed, but never "up to date" when something failed', async () => {
    setMockPriceFailures([])
    await withDraft()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await screen.findByText(/^Updated/)
    setMockPriceFailures([6])
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText('Nothing changed · 1 without a source · 1 failed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText('Prices are up to date · 1 without a source')).toBeTruthy()
  })

  it('a run with no priced rows says so', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    for (const id of [11, 12, 13, 14, 15, 16]) await mockApi.deleteItem(draft.id, id)
    renderApp()
    await screen.findByRole('heading', { name: 'Shares' })
    await screen.findByText('No positions here this week. Add one to get started.')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText('No prices to refresh')).toBeTruthy()
  })

  it('shows a request failure and keeps the button usable', async () => {
    await withDraft()
    vi.spyOn(mockApi, 'refreshPrices').mockRejectedValueOnce(new Error('boom'))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not refresh prices: boom')
    await waitFor(() => expect(refreshButton().getAttribute('aria-disabled')).toBeNull())
  })

  it('the button is aria-disabled (and keeps focus) only while a refresh runs', async () => {
    await withDraft()
    const real = mockApi.refreshPrices.bind(mockApi)
    const gate = hold()
    const spy = vi.spyOn(mockApi, 'refreshPrices').mockImplementation((id, body) => gate.wait().then(() => real(id, body)))
    refreshButton().focus()
    fireEvent.click(refreshButton())
    const running = await screen.findByRole('button', { name: 'Refreshing prices…' })
    expect(running.getAttribute('aria-disabled')).toBe('true')
    expect((running as HTMLButtonElement).disabled).toBe(false)
    expect(document.activeElement).toBe(running)
    fireEvent.click(running)
    gate.release()
    await screen.findByText(/^Updated/)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(refreshButton().getAttribute('aria-disabled')).toBeNull()
  })

  it('a save in progress does not disable the button: the refresh waits its turn in the queue', async () => {
    await withDraft()
    const order: string[] = []
    const real = mockApi.upsertItems.bind(mockApi)
    const gate = hold()
    vi.spyOn(mockApi, 'upsertItems').mockImplementation((id, items) =>
      gate.wait().then(() => {
        order.push('upsert')
        return real(id, items)
      }),
    )
    const realRefresh = mockApi.refreshPrices.bind(mockApi)
    vi.spyOn(mockApi, 'refreshPrices').mockImplementation((id, body) => {
      order.push('refresh')
      return realRefresh(id, body)
    })
    typePrice('Large Bank shares', '290')
    await screen.findByText('Saving…', undefined, { timeout: 2000 })
    expect(refreshButton().getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(refreshButton())
    gate.release()
    await screen.findByText(/kept 1 typed by hand/)
    expect(order).toEqual(['upsert', 'refresh'])
  })

  it('announces the summary in an always-present status element, cleared before each run', async () => {
    await withDraft()
    const statusOf = () => screen.getAllByRole('status').find((el) => el.className.includes('empty:sr-only'))!
    expect(statusOf().textContent).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(statusOf().textContent).toContain('Updated 4'))
    const seen: string[] = []
    const observer = new MutationObserver(() => seen.push(statusOf().textContent ?? ''))
    observer.observe(statusOf(), { childList: true, characterData: true, subtree: true })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(statusOf().textContent).toContain('Updated 1'))
    observer.disconnect()
    expect(seen).toContain('')
  })
})

describe('refresh with unsaved typed values', () => {
  it('does not refresh when a typed price could not be saved, and says so', async () => {
    await withDraft()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await screen.findByText(/^Updated/)
    vi.spyOn(mockApi, 'upsertItems').mockRejectedValue(new ApiError(500, { detail: 'boom' }))
    const refresh = vi.spyOn(mockApi, 'refreshPrices')
    typePrice('Large Bank shares', '290')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText('Prices were not refreshed: save or fix the highlighted rows first.')).toBeTruthy()
    expect(refresh).not.toHaveBeenCalled()
    // The previous summary and failed list are gone; the stored price and origin are untouched.
    expect(screen.queryByText(/^Updated/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Rows without a new price' })).toBeNull()
    const row = await itemOf(11)
    expect(row.price).toBe('321.50000000')
    expect(row.price_origin).toBe('moex')
  })

  it('a price typed while the refresh is running ends manual with the typed value', async () => {
    await withDraft()
    const real = mockApi.refreshPrices.bind(mockApi)
    const gate = hold()
    vi.spyOn(mockApi, 'refreshPrices').mockImplementation((id, body) => gate.wait().then(() => real(id, body)))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await screen.findByRole('button', { name: 'Refreshing prices…' })
    typePrice('Search Corp shares', '4800')
    gate.release()
    await waitFor(async () => expect((await itemOf(12)).price_origin).toBe('manual'))
    const row = await itemOf(12)
    expect(row.price).toBe('4800.00000000')
    await waitFor(() => expect(priceInput('Search Corp shares').value.replace(/\D/g, '')).toBe('4800'))
  })

  it('use auto price on a row with an uncommitted price edit saves the edit first, then overrides it', async () => {
    await withDraft()
    typePrice('Search Corp shares', '4800')
    await waitFor(async () => expect((await itemOf(12)).price_origin).toBe('manual'))
    await screen.findByRole('button', { name: 'Use auto price for Search Corp shares' })
    const order: string[] = []
    const upsert = mockApi.upsertItems.bind(mockApi)
    const refresh = mockApi.refreshPrices.bind(mockApi)
    vi.spyOn(mockApi, 'upsertItems').mockImplementation((id, items) => {
      order.push(`upsert ${items[0].price}`)
      return upsert(id, items)
    })
    vi.spyOn(mockApi, 'refreshPrices').mockImplementation((id, body) => {
      order.push('refresh')
      return refresh(id, body)
    })
    typePrice('Search Corp shares', '4900') // committed, the debounce has not fired
    fireEvent.click(screen.getByRole('button', { name: 'Use auto price for Search Corp shares' }))
    await waitFor(async () => expect((await itemOf(12)).price_origin).toBe('moex'))
    expect(order).toEqual(['upsert 4900', 'refresh'])
    expect((await itemOf(12)).price).toBe('4700.00000000')
  })
})

describe('instrument dialog', () => {
  async function openInstrument(name: string) {
    fireEvent.click(await screen.findByRole('button', { name: `Edit ${name}` }))
    return screen.findByRole('dialog')
  }

  it('offers Yahoo and requires an external id for non-manual sources', async () => {
    await withDraft()
    const dialog = await openInstrument('Large Bank shares')
    const source = (await within(dialog).findByLabelText('Price source')) as HTMLSelectElement
    expect(within(source).getByRole('option', { name: 'Yahoo Finance' })).toBeTruthy()
    fireEvent.change(source, { target: { value: 'yahoo' } })
    const id = within(dialog).getByLabelText(EXTERNAL_ID) as HTMLInputElement
    fireEvent.change(id, { target: { value: '' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await within(dialog).findByText('Enter an external id.')).toBeTruthy()
    expect((await mockApi.instruments()).find((i) => i.id === 1)!.price_source).toBe('moex')
    fireEvent.change(id, { target: { value: 'LBNK' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await mockApi.instruments()).find((i) => i.id === 1)!.price_source).toBe('yahoo'))
    expect((await mockApi.instruments()).find((i) => i.id === 1)!.external_id).toBe('LBNK')
  })

  it('needs no external id for a manual source', async () => {
    await withDraft()
    const dialog = await openInstrument('Large Bank shares')
    fireEvent.change(await within(dialog).findByLabelText('Price source'), { target: { value: 'manual' } })
    expect(within(dialog).queryByLabelText(EXTERNAL_ID)).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await mockApi.instruments()).find((i) => i.id === 1)!.price_source).toBe('manual'))
  })

  it('a new instrument needs an external id unless its source is manual', async () => {
    await withDraft()
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Tech Co shares' } })
    fireEvent.change(within(dialog).getByLabelText('Asset class'), { target: { value: 'share' } })
    fireEvent.change(await within(dialog).findByLabelText('Instrument'), { target: { value: 'new' } })
    fireEvent.change(within(dialog).getByLabelText('Ticker'), { target: { value: 'TECH' } })
    fireEvent.change(within(dialog).getByLabelText('Instrument name'), { target: { value: 'Tech Co' } })
    expect(within(dialog).queryByLabelText(EXTERNAL_ID)).toBeNull() // manual: no id
    fireEvent.change(within(dialog).getByLabelText('Price source'), { target: { value: 'yahoo' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    expect(await within(dialog).findByText('Enter an external id.')).toBeTruthy()
    expect((await mockApi.instruments()).some((i) => i.ticker === 'TECH')).toBe(false)
    fireEvent.change(within(dialog).getByLabelText(EXTERNAL_ID), { target: { value: 'TECH' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    await waitFor(async () => expect((await mockApi.instruments()).find((i) => i.ticker === 'TECH')?.external_id).toBe('TECH'))
  })
})

describe('mock: price origins', () => {
  it('a draft starts carried, a price change is manual, a quantity-only change keeps the origin', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    expect(draft.items.filter((i) => i.qty !== null).every((i) => i.price_origin === 'carried')).toBe(true)
    expect(draft.items.filter((i) => i.qty === null).every((i) => i.price_origin === null)).toBe(true)
    const row = draft.items.find((i) => i.position_id === 11)!
    await mockApi.refreshPrices(draft.id)
    const filled = (await mockApi.snapshot(draft.id)).items.find((i) => i.position_id === 11)!
    expect(filled.price_origin).toBe('moex')
    expect(filled.price_date).toBe('2026-11-20')
    const qtyOnly = await mockApi.upsertItems(draft.id, [{ position_id: 11, qty: '5', price: filled.price! }])
    expect(qtyOnly.items.find((i) => i.position_id === 11)!.price_origin).toBe('moex')
    const typed = await mockApi.upsertItems(draft.id, [{ position_id: 11, qty: row.qty!, price: '1' }])
    expect(typed.items.find((i) => i.position_id === 11)!.price_origin).toBe('manual')
  })

  it('a new row is carried at zero or last week\'s price, manual at any other price', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    const final = (await mockApi.snapshots()).find((s) => s.status === 'final')!
    const last = (await mockApi.snapshot(final.id)).items.find((i) => i.position_id === 11)!
    await mockApi.deleteItem(draft.id, 11)
    await mockApi.deleteItem(draft.id, 12)
    const readd = await mockApi.upsertItems(draft.id, [
      { position_id: 11, qty: '1', price: last.price! },
      { position_id: 12, qty: '1', price: '4321' },
    ])
    expect(readd.items.find((i) => i.position_id === 11)!.price_origin).toBe('carried')
    expect(readd.items.find((i) => i.position_id === 12)!.price_origin).toBe('manual')
    await mockApi.deleteItem(draft.id, 11)
    const zero = await mockApi.upsertItems(draft.id, [{ position_id: 11, qty: '1', price: '0' }])
    expect(zero.items.find((i) => i.position_id === 11)!.price_origin).toBe('carried')
  })

  it('undo of a removed row with a price typed this week stays manual and a refresh leaves it', async () => {
    await withDraft()
    typePrice('Search Corp shares', '4800')
    await waitFor(async () => expect((await itemOf(12)).price_origin).toBe('manual'))
    fireEvent.click(await screen.findByRole('button', { name: /Remove Search Corp/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await itemOf(12))?.price).toBe('4800.00000000'))
    expect((await itemOf(12)).price_origin).toBe('manual')
    const result = await mockApi.refreshPrices((await draftDetail()).id)
    expect(result.rows.find((r) => r.position_id === 12)!.status).toBe('skipped_manual')
  })

  it('a listed manual row with an equal quote gets the source origin and is unchanged', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    await mockApi.upsertItems(draft.id, [{ position_id: 12, qty: '1', price: '4700' }])
    expect((await itemOf(12)).price_origin).toBe('manual')
    const result = await mockApi.refreshPrices(draft.id, { position_ids: [12] })
    expect(result.rows[0].status).toBe('unchanged')
    expect(result.snapshot.items.find((i) => i.position_id === 12)!.price_origin).toBe('moex')
  })

  it('refresh of a final snapshot is a 409', async () => {
    const final = (await mockApi.snapshots()).find((s) => s.status === 'final')!
    await expect(mockApi.refreshPrices(final.id)).rejects.toMatchObject({ status: 409 })
  })
})

describe('price display', () => {
  async function withPrices(prices: Record<number, string>) {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    for (const [id, price] of Object.entries(prices)) {
      const row = draft.items.find((i) => i.position_id === Number(id))!
      await mockApi.upsertItems(draft.id, [{ position_id: Number(id), qty: row.qty!, price }])
    }
    renderApp('shares')
    await screen.findByLabelText('Large Bank shares: price')
  }

  it('shows prices without trailing zeros and groups the thousands', async () => {
    await withPrices({ 11: '40.84', 12: '1000', 13: '83.30999', 15: '0.00012345' })
    // The server stores 8 places ("40.84000000"); the field shows the number.
    expect((await itemOf(11)).price).toBe('40.84000000')
    expect(priceInput('Large Bank shares').value).toBe('40.84')
    expect(priceInput('Search Corp shares').value).toBe('1 000')
    // Quantities too: stored with 8 places, shown without the zeros.
    expect((screen.getByLabelText('Large Bank shares: quantity') as HTMLInputElement).value).toBe('3 100')
    await goStep('Bonds', 'Government bond 2038: price')
    expect(priceInput('Government bond 2038').value).toBe('83.30999')
    await goStep('Funds', 'Index fund: price')
    expect(priceInput('Index fund').value).toBe('0.00012345')
  })

  it('typing the stored value again is not a change', async () => {
    await withPrices({ 11: '40.84' })
    const spy = vi.spyOn(mockApi, 'upsertItems')
    typePrice('Large Bank shares', '40.8400')
    await new Promise((r) => setTimeout(r, 600))
    expect(spy).not.toHaveBeenCalled()
    expect(priceInput('Large Bank shares').value).toBe('40.84')
  })
})
