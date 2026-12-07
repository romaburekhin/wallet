import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { CheckInPage } from './CheckInPage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderApp(step = 'rates') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: [`/check-in?step=${step}`] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
const draftDetail = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const position = async (id: number) => (await mockApi.positions({ include_archived: true })).find((p) => p.id === id)!

async function withDraft(step: string) {
  await mockApi.createSnapshot({ date: '2026-11-21' }) // the latest final snapshot is 2026-11-14
  renderApp(step)
  await screen.findByText(/Week of Nov 21, 2026/)
}

describe('mock: PATCH snapshot date', () => {
  it('moves the draft to a new date, revalues at that date and keeps the rows', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    const patched = await mockApi.updateSnapshot(draft.id, { date: '2026-11-28' })
    expect(patched.date).toBe('2026-11-28')
    expect(patched.items.map((i) => i.value_ccy)).toEqual(draft.items.map((i) => i.value_ccy))
    expect((await mockApi.fxRates('2026-11-28')).length).toBeGreaterThan(0)
  })

  it('answers 409 for a date that is not after the latest final snapshot', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    await expect(mockApi.updateSnapshot(draft.id, { date: '2026-11-14' })).rejects.toMatchObject({ status: 409 })
    await expect(mockApi.updateSnapshot(draft.id, { date: '2025-01-01' })).rejects.toMatchObject({ status: 409 })
  })

  it('answers 409 for a final snapshot and for a reopened week', async () => {
    const latest = (await mockApi.snapshots()).find((s) => s.status === 'final')!
    await expect(mockApi.updateSnapshot(latest.id, { date: '2026-12-01' })).rejects.toMatchObject({ status: 409 })
    await mockApi.reopen(latest.id, { reason: 'typo' })
    await expect(mockApi.updateSnapshot(latest.id, { date: '2026-12-01' })).rejects.toMatchObject({ status: 409 })
  })
})

describe('start of the check-in', () => {
  it('rejects a date that is not after the latest final snapshot and starts nothing', async () => {
    renderApp()
    const date = (await screen.findByLabelText('Week date')) as HTMLInputElement
    fireEvent.change(date, { target: { value: '2026-11-14' } })
    expect(await screen.findByText(/must be after the last final snapshot/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Start week' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(date, { target: { value: '2026-11-16' } }) // not a Saturday, any later date works
    await click('Start week')
    await screen.findByText(/Week of Nov 16, 2026/)
  })
})

describe('changing the date of a check-in draft', () => {
  it('changes the date from the header, refreshes the draft and the rates step', async () => {
    await withDraft('rates')
    await click('Change date')
    fireEvent.change(screen.getByLabelText('Check-in date'), { target: { value: '2026-11-28' } })
    await click('Save date')
    await screen.findByText(/Week of Nov 28, 2026/)
    expect((await draftDetail()).date).toBe('2026-11-28')
    // The rates step now shows the new date.
    await waitFor(() => expect(screen.getByText(/Nov 28, 2026/, { selector: 'p, h2, span, td, th, div' })).toBeTruthy())
    expect(screen.queryByLabelText('Check-in date')).toBeNull()
  })

  it('saves typed balances first, then changes the date', async () => {
    await withDraft('balances')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '777' } })
    fireEvent.blur(card)
    const order: string[] = []
    const upsert = mockApi.upsertItems.bind(mockApi)
    const patch = mockApi.updateSnapshot.bind(mockApi)
    vi.spyOn(mockApi, 'upsertItems').mockImplementation((...a) => (order.push('items'), upsert(...a)))
    vi.spyOn(mockApi, 'updateSnapshot').mockImplementation((...a) => (order.push('date'), patch(...a)))
    await click('Change date')
    fireEvent.change(screen.getByLabelText('Check-in date'), { target: { value: '2026-11-28' } })
    await click('Save date')
    await screen.findByText(/Week of Nov 28, 2026/)
    expect(order).toEqual(['items', 'date'])
    const d = await draftDetail()
    expect(d.items.find((i) => i.position_id === 1)!.value_ccy).toBe('777.0000')
    expect(d.date).toBe('2026-11-28')
  })

  it('shows a 409 from the server inline and keeps the editor open', async () => {
    await withDraft('rates')
    vi.spyOn(mockApi, 'updateSnapshot').mockRejectedValueOnce(new ApiError(409, { detail: 'A snapshot for 2026-11-28 already exists' }))
    await click('Change date')
    fireEvent.change(screen.getByLabelText('Check-in date'), { target: { value: '2026-11-28' } })
    await click('Save date')
    expect(await screen.findByText(/A snapshot for 2026-11-28 already exists/)).toBeTruthy()
    expect((screen.getByLabelText('Check-in date') as HTMLInputElement).value).toBe('2026-11-28')
    expect((await draftDetail()).date).toBe('2026-11-21')
    // The failed attempt is not a problem of the check-in itself: no failed-save banner.
    expect(screen.queryByText(/Could not save/)).toBeNull()
  })

  it('refuses a date before the last final snapshot without calling the server', async () => {
    await withDraft('rates')
    const spy = vi.spyOn(mockApi, 'updateSnapshot')
    await click('Change date')
    fireEvent.change(screen.getByLabelText('Check-in date'), { target: { value: '2026-11-10' } })
    expect(screen.getByText(/must be after the last final snapshot/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save date' }) as HTMLButtonElement).disabled).toBe(true)
    expect(spy).not.toHaveBeenCalled()
  })

  it('cancels with Escape', async () => {
    await withDraft('rates')
    await click('Change date')
    fireEvent.keyDown(screen.getByLabelText('Check-in date'), { key: 'Escape' })
    expect(screen.queryByLabelText('Check-in date')).toBeNull()
    expect((await draftDetail()).date).toBe('2026-11-21')
  })

  it('is not offered on a reopened week', async () => {
    const latest = (await mockApi.snapshots()).find((s) => s.status === 'final')!
    await mockApi.reopen(latest.id, { reason: 'typo' })
    renderApp('balances')
    await screen.findByText('reopened')
    expect(screen.queryByRole('button', { name: 'Change date' })).toBeNull()
  })
})

describe('renaming in the balances table', () => {
  async function toBalances(step = 'cash', row = 'Debit card: balance') {
    await withDraft(step)
    await screen.findByLabelText(row)
  }

  it('renames a position with Enter through the queue', async () => {
    await toBalances()
    await click('Rename Debit card')
    const input = screen.getByLabelText('Debit card: name')
    fireEvent.change(input, { target: { value: '  Main card ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByRole('button', { name: 'Rename Main card' })
    expect((await position(1)).name).toBe('Main card')
    expect(screen.getByLabelText('Main card: balance')).toBeTruthy()
  })

  it('saves what is typed in a balance before the rename', async () => {
    await toBalances()
    const card = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '4242' } })
    fireEvent.blur(card)
    await click('Rename Debit card')
    const input = screen.getByLabelText('Debit card: name')
    fireEvent.change(input, { target: { value: 'Main card' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByRole('button', { name: 'Rename Main card' })
    expect((await draftDetail()).items.find((i) => i.position_id === 1)!.value_ccy).toBe('4242.0000')
  })

  it('cancels with Escape without a request', async () => {
    await toBalances()
    const spy = vi.spyOn(mockApi, 'updatePosition')
    await click('Rename Debit card')
    const input = screen.getByLabelText('Debit card: name')
    fireEvent.change(input, { target: { value: 'Nope' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText('Debit card: name')).toBeNull()
    expect(screen.getByRole('button', { name: 'Rename Debit card' })).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
  })

  it('shows a duplicate-name 409 inline and keeps the typed text', async () => {
    await toBalances('debts', 'Mortgage: balance')
    await click('Rename Mortgage')
    const input = screen.getByLabelText('Mortgage: name') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Savings account' } }) // same currency and bank as the deposit
    fireEvent.keyDown(input, { key: 'Enter' })
    const alert = await screen.findByText(/already exists at this institution/)
    expect(alert.getAttribute('role')).toBe('alert')
    expect((screen.getByLabelText('Mortgage: name') as HTMLInputElement).value).toBe('Savings account')
    expect((await position(9)).name).toBe('Mortgage')
  })

  it('does not accept an empty name', async () => {
    await toBalances()
    const spy = vi.spyOn(mockApi, 'updatePosition')
    await click('Rename Debit card')
    const input = screen.getByLabelText('Debit card: name')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('The name must not be empty.')).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
  })

  it('renames a security through its instrument, and edits the ticker the same way', async () => {
    await toBalances('shares', 'Large Bank shares: price')
    await click('Rename Large Bank')
    fireEvent.change(screen.getByLabelText('Large Bank: name'), { target: { value: 'Big Bank' } })
    fireEvent.keyDown(screen.getByLabelText('Large Bank: name'), { key: 'Enter' })
    await screen.findByRole('button', { name: 'Rename Big Bank' })
    expect((await mockApi.instruments()).find((i) => i.id === 1)!.name).toBe('Big Bank')
    expect((await position(11)).name).toBe('Large Bank shares') // the position keeps its own name

    await click('Edit ticker of Big Bank')
    fireEvent.change(screen.getByLabelText('Big Bank: ticker'), { target: { value: 'BIGB' } })
    fireEvent.keyDown(screen.getByLabelText('Big Bank: ticker'), { key: 'Enter' })
    await screen.findByRole('button', { name: 'Edit ticker of Big Bank' })
    expect((await mockApi.instruments()).find((i) => i.id === 1)!.ticker).toBe('BIGB')
  })

  it('shows a duplicate ticker inline', async () => {
    await toBalances('shares', 'Large Bank shares: price')
    await click('Edit ticker of Large Bank')
    fireEvent.change(screen.getByLabelText('Large Bank: ticker'), { target: { value: 'SRCH' } })
    fireEvent.keyDown(screen.getByLabelText('Large Bank: ticker'), { key: 'Enter' })
    expect(await screen.findByText(/Instrument SRCH already exists/)).toBeTruthy()
  })

  it('does not trap the arrow keys or Tab while a name is being edited', async () => {
    await toBalances()
    await click('Rename Debit card')
    const input = screen.getByLabelText('Debit card: name')
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']) {
      expect(fireEvent.keyDown(input, { key })).toBe(true) // not default-prevented
    }
    // Leaving the field without Enter or Escape saves the change (nothing typed is lost).
    fireEvent.change(input, { target: { value: 'Card two' } })
    fireEvent.blur(input)
    await screen.findByRole('button', { name: 'Rename Card two' })
    expect((await position(1)).name).toBe('Card two')
  })

  it('shows the per-class columns in the real page and no horizontal-scroll width on the tables', async () => {
    await toBalances('crypto', 'Bitcoin: price')
    const crypto = within(screen.getByRole('region', { name: 'Crypto' }))
    expect(crypto.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'Bank', 'Currency', 'Quantity', 'Price', 'Value', 'Change', 'In RUB', 'Invest', 'Edit', 'Remove'])
    for (const t of screen.getAllByRole('table')) expect(t.className).not.toMatch(/min-w-/)
  })
})
