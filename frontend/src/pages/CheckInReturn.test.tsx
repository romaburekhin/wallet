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
  window.localStorage.clear()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const NAME = 'Loan to Alex' // position 8, a receivable at 80% in the mock data

function renderApp(step = 'debts') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter(
    [
      { path: 'check-in', element: <CheckInPage /> },
      { path: 'history', element: <p>History page</p> },
    ],
    { initialEntries: [`/check-in?step=${step}`] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

const cell = () => screen.getByLabelText(`${NAME}: return %`) as HTMLInputElement
const balance = () => screen.getByLabelText(`${NAME}: balance`) as HTMLInputElement
const row = () => cell().closest('tr')!
const draft = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const loan = async () => (await draft()).items.find((i) => i.position_id === 8)!
const position = async () => (await mockApi.positions({ include_archived: true })).find((p) => p.id === 8)!
const commit = (value: string) => {
  fireEvent.focus(cell())
  fireEvent.change(cell(), { target: { value } })
  fireEvent.blur(cell())
}

/** A new week with a round balance, so the amounts below are easy to read. */
async function open() {
  const created = await mockApi.createSnapshot({ date: '2026-11-21' })
  await mockApi.upsertItems(created.id, [{ position_id: 8, value_ccy: '200000' }])
  const router = renderApp()
  await screen.findByLabelText(`${NAME}: return %`)
  return router
}

describe('Return % on the receivables table', () => {
  it('shows the share, the expected amount with the full one under it, and what is owed in the section bar', async () => {
    await open()
    expect(cell().value).toBe('80')
    expect(within(row()).getByText('₽160,000')).toBeTruthy()
    expect(within(row()).getByTestId('owed-line').textContent).toBe('of ₽200,000')
    expect(screen.getByTestId('owed-total').textContent).toBe('₽200,000 owed')
    expect(screen.getByTestId('group-total-receivable').textContent).toBe('₽160,000')
    const table = screen.getByRole('table', { name: 'Receivables balances' })
    const headers = within(table).getAllByRole('columnheader')
    const header = headers.find((h) => h.textContent === 'Return %')!
    expect(header.getAttribute('title')).toBe('How likely you are to get this back. Net worth counts this share.')
    expect(headers.indexOf(header)).toBe(headers.findIndex((h) => h.textContent === 'Balance') + 1)
    // Liabilities have no such column.
    expect(within(screen.getByRole('table', { name: 'Liabilities balances' })).queryByText('Return %')).toBeNull()
  })

  it('saves on blur with a PATCH of the position; the row, the section and the totals follow', async () => {
    await open()
    const patch = vi.spyOn(mockApi, 'updatePosition')
    commit('50')
    await waitFor(() => expect(patch).toHaveBeenCalledWith(8, { return_pct: 50 }))
    await waitFor(() => expect(screen.getByTestId('group-total-receivable').textContent).toBe('₽100,000'))
    expect((await loan()).value_base).toBe('100000.0000')
    expect((await position()).return_pct).toBe(50)
    expect(cell().value).toBe('50')
  })

  it('shows a week at 0% with nothing expected and the whole amount owed', async () => {
    await open()
    commit('0')
    await waitFor(() => expect(screen.getByTestId('group-total-receivable').textContent).toBe('₽0'))
    expect(within(row()).getByTestId('owed-line').textContent).toBe('of ₽200,000')
    expect(screen.getByTestId('owed-total').textContent).toBe('₽200,000 owed')
    expect(balance().value).toBe('200 000')
  })

  it('takes an empty field as 100 and then shows no second amounts', async () => {
    await open()
    const patch = vi.spyOn(mockApi, 'updatePosition')
    commit('')
    await waitFor(() => expect(patch).toHaveBeenCalledWith(8, { return_pct: 100 }))
    await waitFor(() => expect(cell().value).toBe('100'))
    expect(screen.queryByTestId('owed-line')).toBeNull()
    expect(screen.queryByTestId('owed-total')).toBeNull()
  })

  it.each(['101', '-1', '12.5', '50%', 'abc'])('rejects %s with an error on the row and sends nothing', async (value) => {
    await open()
    const patch = vi.spyOn(mockApi, 'updatePosition')
    commit(value)
    expect(within(row()).getByRole('alert').textContent).toBe('Return % must be a whole number from 0 to 100.')
    expect(cell().getAttribute('aria-invalid')).toBe('true')
    expect(cell().value).toBe(value)
    expect(patch).not.toHaveBeenCalled()
    fireEvent.keyDown(cell(), { key: 'Escape' })
    expect(cell().value).toBe('80')
    expect(within(row()).queryByRole('alert')).toBeNull()
  })

  it('Escape restores the saved value, and the blur after it sends nothing', async () => {
    await open()
    const patch = vi.spyOn(mockApi, 'updatePosition')
    fireEvent.change(cell(), { target: { value: '5' } })
    fireEvent.keyDown(cell(), { key: 'Escape' })
    expect(cell().value).toBe('80')
    fireEvent.blur(cell())
    expect(patch).not.toHaveBeenCalled()
  })

  const serverError = () => new ApiError(500, { detail: 'Server said no' })
  const rowError = () => within(row()).getByRole('alert').textContent
  const FAILED = 'Could not change the return % of Loan to Alex: Server said no'

  /** Commits `value` with the PATCH failing, and waits for the error on the row. */
  async function failedSave(value: string) {
    vi.spyOn(mockApi, 'updatePosition').mockRejectedValueOnce(serverError())
    commit(value)
    await waitFor(() => expect(rowError()).toBe(FAILED))
  }

  it('keeps the typed value of a failed save, and holds back finalizing', async () => {
    await open()
    await failedSave('10')
    expect(cell().value).toBe('10')
    expect(cell().getAttribute('aria-invalid')).toBe('true')
    expect((await position()).return_pct).toBe(80)
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))
    expect(((await screen.findByRole('button', { name: /Finalize/ })) as HTMLButtonElement).disabled).toBe(true)
  })

  it('holds navigation away after a failed save', async () => {
    const router = await open()
    await failedSave('10')
    void router.navigate('/history')
    expect(await screen.findByRole('dialog', { name: 'Leave with unsaved changes?' })).toBeTruthy()
    expect(screen.queryByText('History page')).toBeNull()
  })

  it('retries a failed save when the cell is committed again', async () => {
    await open()
    await failedSave('10')
    fireEvent.blur(cell())
    await waitFor(async () => expect((await loan()).return_pct).toBe(10))
    await waitFor(() => expect(within(row()).queryByRole('alert')).toBeNull())
    expect(cell().value).toBe('10')
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))
    await waitFor(() => expect((screen.getByRole('button', { name: /Finalize/ }) as HTMLButtonElement).disabled).toBe(false))
  })

  it('gives a failed save up on Escape, and still sends the old value if it is typed afterwards', async () => {
    await open()
    await failedSave('10')
    fireEvent.keyDown(cell(), { key: 'Escape' })
    expect(cell().value).toBe('80')
    expect(screen.queryByText(/Could not change the return %/)).toBeNull() // the row's error and the status line
    const patch = vi.spyOn(mockApi, 'updatePosition')
    patch.mockClear()
    fireEvent.blur(cell())
    expect(patch).not.toHaveBeenCalled()
    fireEvent.change(cell(), { target: { value: '8' } })
    commit('80') // the request may have reached the server after all
    await waitFor(() => expect(patch).toHaveBeenCalledWith(8, { return_pct: 80 }))
  })

  const RELOAD_FAILED = /was saved, but the week could not be reloaded/

  it('after a failed reload never shows the old number as saved, and sends it again when typed', async () => {
    await open()
    const reload = vi.spyOn(mockApi, 'snapshot').mockRejectedValue(serverError())
    commit('10')
    await waitFor(() => expect(rowError()).toMatch(RELOAD_FAILED))
    expect(cell().value).toBe('10')
    fireEvent.keyDown(cell(), { key: 'Escape' }) // the server has 10: the cached 80 must not come back
    expect(cell().value).toBe('10')
    expect(rowError()).toMatch(RELOAD_FAILED)
    reload.mockRestore()
    const patch = vi.spyOn(mockApi, 'updatePosition')
    commit('80')
    await waitFor(() => expect(patch).toHaveBeenCalledWith(8, { return_pct: 80 }))
    await waitFor(async () => expect((await loan()).return_pct).toBe(80))
    await waitFor(() => expect(within(row()).queryByRole('alert')).toBeNull())
    expect(cell().value).toBe('80')
  })

  it('fetches the week again after a failed reload, and Escape then shows the saved value', async () => {
    await open()
    vi.spyOn(mockApi, 'snapshot').mockRejectedValueOnce(serverError())
    commit('10')
    await waitFor(() => expect(rowError()).toMatch(RELOAD_FAILED))
    await waitFor(() => expect(screen.getByTestId('group-total-receivable').textContent).toBe('₽20,000'))
    fireEvent.keyDown(cell(), { key: 'Escape' })
    expect(cell().value).toBe('10')
    expect(within(row()).queryByRole('alert')).toBeNull()
  })

  it('keeps "Try again" for a typed balance when the share save after it fails too', async () => {
    await open()
    vi.spyOn(mockApi, 'upsertItems').mockRejectedValue(new ApiError(500, { detail: 'Disk full' }))
    vi.spyOn(mockApi, 'updatePosition').mockRejectedValueOnce(serverError())
    fireEvent.change(balance(), { target: { value: '300000' } })
    fireEvent.blur(balance())
    commit('50')
    await waitFor(() => expect(rowError()).toBe(FAILED))
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.getAllByRole('alert').some((a) => a.textContent?.includes('Could not save: Disk full. Could not change the return %'))).toBe(true)
  })

  it('settles the cell by the request, not by the value: 50, 60, 50 with the last one failing', async () => {
    await open()
    const real = mockApi.updatePosition.bind(mockApi)
    let release!: () => void
    const patch = vi
      .spyOn(mockApi, 'updatePosition')
      .mockImplementationOnce((id, body) => new Promise((resolve) => (release = () => resolve(real(id, body)))))
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(serverError())
    commit('50')
    await waitFor(() => expect(release).toBeTypeOf('function'))
    commit('60')
    commit('50')
    release()
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(rowError()).toBe(FAILED))
    expect(cell().value).toBe('50')
  })

  it('saves a typed balance first, then the share', async () => {
    await open()
    const order: string[] = []
    const upsert = mockApi.upsertItems.bind(mockApi)
    const patch = mockApi.updatePosition.bind(mockApi)
    vi.spyOn(mockApi, 'upsertItems').mockImplementation((...a) => (order.push('items'), upsert(...a)))
    vi.spyOn(mockApi, 'updatePosition').mockImplementation((...a) => (order.push('position'), patch(...a)))
    fireEvent.change(balance(), { target: { value: '300000' } })
    fireEvent.blur(balance())
    commit('50')
    await waitFor(() => expect(order).toEqual(['items', 'position']))
    await waitFor(async () => expect((await loan()).value_base).toBe('150000.0000'))
  })

  it('sends a second value typed while the first is saving, even one equal to the row', async () => {
    await open()
    const real = mockApi.updatePosition.bind(mockApi)
    let release!: () => void
    const patch = vi.spyOn(mockApi, 'updatePosition').mockImplementationOnce((id, body) => new Promise((resolve) => (release = () => resolve(real(id, body)))))
    commit('50')
    await waitFor(() => expect(release).toBeTypeOf('function'))
    commit('80')
    release()
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2))
    await waitFor(async () => expect((await loan()).return_pct).toBe(80))
    await waitFor(() => expect(cell().value).toBe('80'))
  })

  it('holds back finalizing until the share is saved, and keeps it across a step change', async () => {
    await open()
    const real = mockApi.updatePosition.bind(mockApi)
    let release!: () => void
    vi.spyOn(mockApi, 'updatePosition').mockImplementationOnce((id, body) => new Promise((resolve) => (release = () => resolve(real(id, body)))))
    commit('25')
    await waitFor(() => expect(release).toBeTypeOf('function'))
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))
    const finalize = (await screen.findByRole('button', { name: /Finalize/ })) as HTMLButtonElement
    expect(finalize.disabled).toBe(true)
    release()
    await waitFor(() => expect(finalize.disabled).toBe(false))
    expect((await loan()).return_pct).toBe(25)
  })

  it('is part of the keyboard order: Tab, the arrows and Enter', async () => {
    await open()
    balance().focus()
    fireEvent.keyDown(balance(), { key: 'Tab' })
    expect(document.activeElement).toBe(cell())
    fireEvent.keyDown(cell(), { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(balance())
    balance().setSelectionRange(balance().value.length, balance().value.length)
    fireEvent.keyDown(balance(), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(cell())
    cell().setSelectionRange(cell().value.length, cell().value.length)
    fireEvent.keyDown(cell(), { key: 'ArrowRight' })
    expect(document.activeElement?.getAttribute('aria-label')).toBe(`Counts towards the investment portfolio: ${NAME}`)
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(cell())
    const patch = vi.spyOn(mockApi, 'updatePosition')
    fireEvent.change(cell(), { target: { value: '60' } })
    fireEvent.keyDown(cell(), { key: 'Enter' }) // on to the row below, which saves
    expect(document.activeElement).not.toBe(cell())
    await waitFor(() => expect(patch).toHaveBeenCalledWith(8, { return_pct: 60 }))
  })

  it('in a reopened week sends a value that differs from the row, even when the position already has it', async () => {
    const latest = (await mockApi.snapshots())[0]
    await mockApi.updatePosition(8, { return_pct: 30 }) // no open draft: the final week keeps 80
    await mockApi.reopen(latest.id, { reason: 'fix' })
    renderApp()
    await screen.findByLabelText(`${NAME}: return %`)
    expect(cell().value).toBe('80')
    const patch = vi.spyOn(mockApi, 'updatePosition')
    commit('30')
    await waitFor(() => expect(patch).toHaveBeenCalledWith(8, { return_pct: 30 }))
    await waitFor(async () => expect((await mockApi.snapshot(latest.id)).items.find((i) => i.position_id === 8)!.return_pct).toBe(30))
    await waitFor(() => expect(cell().value).toBe('30'))
  })
})
