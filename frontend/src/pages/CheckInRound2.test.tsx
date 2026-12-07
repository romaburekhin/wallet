import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { localToday } from '@/lib/dates'
import { CheckInPage } from './CheckInPage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderApp(step: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: [`/check-in?step=${step}`] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}
const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))

async function withDraft(step: string) {
  await mockApi.createSnapshot({ date: '2026-11-21' })
  renderApp(step)
  await screen.findByText(/Week of Nov 21, 2026/)
}

describe('a failed save is not hidden by a later success', () => {
  it('keeps the error and Try again when a rename succeeds after a 500 on the typed balance', async () => {
    await withDraft('cash')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '555' } })
    fireEvent.blur(card)
    // Every save of the typed balance fails, not just the first one: the 350 ms save debounce can fire before the rename
    // (under load) or the rename's own flush can be the first attempt. Either way the balance is still unsaved afterwards.
    const failing = vi.spyOn(mockApi, 'upsertItems').mockRejectedValue(new ApiError(500, { detail: 'boom' }))
    await click('Rename Euro account')
    const input = screen.getByLabelText('Euro account: name')
    fireEvent.change(input, { target: { value: 'Rainy day' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByRole('button', { name: 'Rename Rainy day' })
    expect((await mockApi.positions({ include_archived: true })).find((p) => p.id === 4)!.name).toBe('Rainy day')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.queryByText('All changes saved')).toBeNull()
    // Trying again saves it (the server is back) and clears the error.
    failing.mockRestore()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('All changes saved')
  })
})

describe('changing the date while rates are on screen', () => {
  it('makes the rates read-only while the date is being changed', async () => {
    await withDraft('rates')
    let release: () => void = () => {}
    const real = mockApi.updateSnapshot.bind(mockApi)
    vi.spyOn(mockApi, 'updateSnapshot').mockImplementation((id, body) => new Promise<void>((resolve) => (release = resolve)).then(() => real(id, body)))
    await click('Change date')
    fireEvent.change(screen.getByLabelText('Check-in date'), { target: { value: '2026-11-28' } })
    await click('Save date')
    const usd = (await screen.findByLabelText('USD rate')) as HTMLInputElement
    await waitFor(() => expect(usd.readOnly).toBe(true))
    expect((screen.getByRole('button', { name: 'Refresh from CBR' }) as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(release).not.toBe(undefined))
    release()
    await screen.findByText(/Week of Nov 28, 2026/)
    await waitFor(() => expect((screen.getByLabelText('USD rate') as HTMLInputElement).readOnly).toBe(false))
  })

  it('shows the rates of the new date afterwards', async () => {
    await withDraft('rates')
    const current = await mockApi.fxRates('2026-11-21')
    await mockApi.putFxRates('2026-11-28', current.map((r) => ({ ccy: r.ccy, rate_to_base: r.ccy === 'USD' ? '77.00000000' : r.rate_to_base })))
    const before = ((await screen.findByLabelText('USD rate')) as HTMLInputElement).value
    expect(before).not.toBe('77')
    const spy = vi.spyOn(mockApi, 'fxRates')
    await click('Change date')
    fireEvent.change(screen.getByLabelText('Check-in date'), { target: { value: '2026-11-28' } })
    await click('Save date')
    await screen.findByText(/Week of Nov 28, 2026/)
    await waitFor(() => expect((screen.getByLabelText('USD rate') as HTMLInputElement).value).toBe('77'))
    expect(spy).toHaveBeenCalledWith('2026-11-28')
  })

  it('does not send the date while a typed rate is still unsaved', async () => {
    await withDraft('rates')
    const spy = vi.spyOn(mockApi, 'updateSnapshot')
    const usd = (await screen.findByLabelText('USD rate')) as HTMLInputElement
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: '88.5' } }) // typed, not left yet: unsaved
    await click('Change date')
    fireEvent.change(screen.getByLabelText('Check-in date'), { target: { value: '2026-11-28' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save date' }))
    expect(await screen.findByText(/Finish the exchange rates first/)).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('focus stays after a failed inline save', () => {
  it('keeps focus in the name field on a 409', async () => {
    await withDraft('debts')
    await screen.findByLabelText('Mortgage: balance')
    await click('Rename Mortgage')
    const input = screen.getByLabelText('Mortgage: name') as HTMLInputElement
    input.focus()
    fireEvent.change(input, { target: { value: 'Savings account' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText(/already exists at this institution/)
    expect(document.activeElement).toBe(input)
    expect(input.readOnly).toBe(false)
  })
})

describe('start date and mocks', () => {
  it('defaults to today but never before the day after the latest final snapshot', async () => {
    renderApp('rates')
    const date = (await screen.findByLabelText('Week date')) as HTMLInputElement
    expect(date.value).toBe(localToday() > '2026-11-15' ? localToday() : '2026-11-15')
  })

  it('mock: an explicit null date is a 422', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    await expect(mockApi.updateSnapshot(draft.id, { date: null })).rejects.toMatchObject({ status: 422 })
  })

  it('mock: a rename shows in final snapshots too, and the seeded series has an approximate point', async () => {
    const final = (await mockApi.snapshots()).find((s) => s.status === 'final')!
    await mockApi.updatePosition(1, { name: 'Renamed card' })
    expect((await mockApi.snapshot(final.id)).items.find((i) => i.position_id === 1)!.position_name).toBe('Renamed card')
    const series = await mockApi.fxSeries('USD')
    expect(series.filter((p) => p.rate_date !== p.date)).toHaveLength(1)
  })
})
