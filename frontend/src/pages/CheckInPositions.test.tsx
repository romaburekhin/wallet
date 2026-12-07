import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { insertAtCaret, pasteText, typeKeys, typeOver } from '@/test/typing'
import { CheckInPage } from './CheckInPage'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: ['/check-in'] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))

/** Opens the check-in on Bank & Cash, or on another balance step (by its stepper label) with one of its rows. */
async function toBalances(stepLabel?: string, row = 'Debit card: balance') {
  renderApp()
  await click('Start week')
  await click('Continue')
  await screen.findByLabelText('Debit card: balance')
  if (stepLabel) fireEvent.click(within(screen.getByRole('list', { name: 'Check-in steps' })).getByRole('button', { name: new RegExp(stepLabel) }))
  await screen.findByLabelText(row)
  // The currency list arrives separately from the table.
  await waitFor(() => expect(within(screen.getAllByLabelText(/: currency$/)[0]).getByRole('option', { name: 'USD' })).toBeTruthy())
}

async function openEdit(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: `Edit ${name}` }))
  return screen.findByRole('dialog')
}

const draftDetail = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const position = async (id: number) => (await mockApi.positions({ include_archived: true })).find((p) => p.id === id)!
const NEW_NAME = 'Банк'

describe('editing a position from the balances grid', () => {
  it('has a pencil button on every row that opens the edit dialog prefilled', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('Debit card')
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Archive position' })).toBeTruthy()
    // Only the rows of this step: Bank & Cash.
    const rows = (await draftDetail()).items.filter((i) => i.position_id !== null && ['bank_cash', 'cash'].includes(i.asset_class))
    expect(screen.getAllByRole('button', { name: /^Edit / }).length).toBeGreaterThanOrEqual(rows.length)
  })

  it('changes the currency of a non-security directly', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    await within(dialog).findByRole('option', { name: 'EUR' }) // the currency list loads separately
    fireEvent.change(within(dialog).getByLabelText('Currency'), { target: { value: 'EUR' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await position(1)).ccy).toBe('EUR'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('edits instrument name, ticker and ISIN, and confirms a currency change in the form', async () => {
    await toBalances('Shares', 'Large Bank shares: price')
    const dialog = await openEdit('Large Bank shares')
    const name = (await within(dialog).findByLabelText('Instrument name')) as HTMLInputElement
    expect(name.value).toBe('Large Bank')
    await within(dialog).findByRole('option', { name: 'USD' })
    fireEvent.change(name, { target: { value: NEW_NAME } })
    fireEvent.change(within(dialog).getByLabelText('Ticker'), { target: { value: 'LB2' } })
    fireEvent.change(within(dialog).getByLabelText('ISIN (optional)'), { target: { value: 'RU0000000001' } })
    fireEvent.change(within(dialog).getByLabelText('Currency'), { target: { value: 'USD' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    const confirm = await within(dialog).findByRole('alertdialog')
    expect(confirm.textContent).toMatch(/every position holding this security/)
    expect((await mockApi.instruments()).find((i) => i.id === 1)!.ccy).toBe('RUB') // not yet
    fireEvent.click(within(confirm).getByRole('button', { name: 'Change currency' }))
    await waitFor(async () => {
      const ins = (await mockApi.instruments()).find((i) => i.id === 1)!
      expect(ins).toMatchObject({ name: NEW_NAME, ticker: 'LB2', isin: 'RU0000000001', ccy: 'USD' })
    })
    expect((await mockApi.positions()).find((p) => p.id === 11)!.ccy).toBe('USD')
  })

  it('edits the bank with the dropdown, adding a new bank inline', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    const select = within(dialog).getByLabelText('Bank (optional)') as HTMLSelectElement
    const add = [...select.options].find((o) => o.textContent === 'Add new bank…')!
    fireEvent.change(select, { target: { value: add.value } })
    fireEvent.change(within(dialog).getByLabelText('Bank: new bank name'), { target: { value: 'Omega' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save new bank' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await position(1)).institution).toBe('Omega'))
  })

  it('edits the comment', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    fireEvent.change(within(dialog).getByLabelText('Comment (optional)'), { target: { value: 'main card' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await position(1)).comment).toBe('main card'))
  })
})

describe('archiving from the edit dialog', () => {
  it('archives the position, drops its row from the open draft and closes the dialog, without a confirm', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    await waitFor(() => expect(screen.queryByLabelText('Debit card: balance')).toBeNull())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((await position(1)).is_active).toBe(false)
    expect((await draftDetail()).items.some((i) => i.position_id === 1)).toBe(false)
    // It is now offered for restoring.
    fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
    expect(within(screen.getByRole('list', { name: 'Archived positions' })).getByRole('button', { name: 'Restore Debit card' })).toBeTruthy()
  })

  it('does not archive when the dialog is cancelled', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect((await position(1)).is_active).toBe(true)
    expect(screen.getByLabelText('Debit card: balance')).toBeTruthy()
  })
})

describe('restoring archived positions', () => {
  it('lists archived positions, restores one and gives it a row in its class group', async () => {
    await toBalances()
    expect(screen.queryByLabelText('Old e-wallet: balance')).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
    const list = screen.getByRole('list', { name: 'Archived positions' })
    expect(within(list).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(within(list).getByRole('button', { name: 'Restore Old e-wallet' }))
    const input = await screen.findByLabelText('Old e-wallet: balance')
    expect(within(screen.getByRole('region', { name: 'Bank accounts' })).getByLabelText('Old e-wallet: balance')).toBe(input)
    expect((input as HTMLInputElement).value).toBe('0')
    expect((await position(17)).is_active).toBe(true)
    expect((await draftDetail()).items.some((i) => i.position_id === 17)).toBe(true)
    // Nothing archived is left, so the control is gone.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore archived' })).toBeNull())
  })

  it('is not shown when there are no archived positions', async () => {
    await mockApi.updatePosition(17, { is_active: true })
    await toBalances()
    expect(screen.getByRole('button', { name: 'Add position' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Restore archived' })).toBeNull()
  })

  it('shows a restore that the server rejected and adds no row', async () => {
    await toBalances()
    const real = mockApi.updatePosition
    mockApi.updatePosition = async () => {
      throw new Error('the server said no')
    }
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
      fireEvent.click(screen.getByRole('button', { name: 'Restore Old e-wallet' }))
      await screen.findByText(/Could not restore Old e-wallet: the server said no/)
      expect(screen.queryByLabelText('Old e-wallet: balance')).toBeNull()
    } finally {
      mockApi.updatePosition = real
    }
  })
})

async function toReopenedBalances(archiveDebitCard = false) {
  const latest = (await mockApi.snapshots()).find((s) => s.status === 'final')!
  await mockApi.reopen(latest.id, { reason: 'fix' })
  // Archived after the reopen: the reopened week keeps its row of the position.
  if (archiveDebitCard) await mockApi.updatePosition(1, { is_active: false })
  renderApp()
  await click('Continue')
  await screen.findByLabelText('Debit card: balance')
  await screen.findByRole('button', { name: 'Edit Debit card' }) // the positions have loaded
  return latest
}
const rowOf = async (draftId: number, positionId: number) => (await mockApi.snapshot(draftId)).items.find((i) => i.position_id === positionId)

describe('archive and restore in a reopened week', () => {
  it('archiving only changes the position: the recorded row stays, nothing is deleted', async () => {
    const latest = await toReopenedBalances()
    const before = await rowOf(latest.id, 1)
    const del = vi.spyOn(mockApi, 'deleteItem')
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(async () => expect((await position(1)).is_active).toBe(false))
    expect(del).not.toHaveBeenCalled()
    expect(await rowOf(latest.id, 1)).toEqual(before)
    expect(screen.getByLabelText('Debit card: balance')).toBeTruthy()
    expect(screen.queryByText(/removed it from this week/)).toBeNull() // no undo banner: nothing was removed
  })

  it('restoring a position that still has its row only reactivates it and never touches the row', async () => {
    const latest = await toReopenedBalances(true)
    const before = await rowOf(latest.id, 1)
    expect(before?.value_ccy).not.toMatch(/^0(\.0+)?$/)
    const upsert = vi.spyOn(mockApi, 'upsertItems')
    fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore Debit card' }))
    await waitFor(async () => expect((await position(1)).is_active).toBe(true))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore Debit card' })).toBeNull())
    expect(upsert).not.toHaveBeenCalled()
    expect(await rowOf(latest.id, 1)).toEqual(before)
  })

  it('offers no Archive action for a position that is already archived', async () => {
    await toReopenedBalances(true)
    const dialog = await openEdit('Debit card')
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Archive position' })).toBeNull()
  })

  it('saving a comment change leaves the row flag alone: in_invest_portfolio is not sent unless it changed', async () => {
    const latest = await toReopenedBalances()
    const flag = (await rowOf(latest.id, 1))!.in_invest_portfolio
    const patch = vi.spyOn(mockApi, 'updatePosition')
    const dialog = await openEdit('Debit card')
    fireEvent.change(within(dialog).getByLabelText('Comment (optional)'), { target: { value: 'main card' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await position(1)).comment).toBe('main card'))
    const body = patch.mock.calls.find((c) => c[0] === 1)![1]
    expect('in_invest_portfolio' in body).toBe(false)
    expect((await rowOf(latest.id, 1))!.in_invest_portfolio).toBe(flag)
  })

  it('sends in_invest_portfolio when the checkbox in the dialog was changed', async () => {
    await toReopenedBalances()
    const patch = vi.spyOn(mockApi, 'updatePosition')
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /In the investment portfolio/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patch.mock.calls.find((c) => c[0] === 1)![1].in_invest_portfolio).toBeTypeOf('boolean'))
  })
})

describe('archive in a new week', () => {
  it('removes the row with an Undo banner; Undo reactivates the position and brings the row back with its values', async () => {
    await toBalances()
    const before = (await draftDetail()).items.find((i) => i.position_id === 1)!
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    const banner = await screen.findByText('Archived Debit card (Bank & Cash) and removed it from this week.')
    expect((await position(1)).is_active).toBe(false)
    fireEvent.click(within(banner.closest('p')!).getByRole('button', { name: 'Undo' }))
    await screen.findByLabelText('Debit card: balance')
    expect((await position(1)).is_active).toBe(true)
    const after = (await draftDetail()).items.find((i) => i.position_id === 1)!
    expect(after.value_ccy).toBe(before.value_ccy)
  })

  it('drops the Undo banner when the same position is restored, so Undo cannot overwrite the new row', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    await screen.findByText('Archived Debit card (Bank & Cash) and removed it from this week.')
    fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore Debit card' }))
    const input = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    expect(screen.queryByText('Archived Debit card (Bank & Cash) and removed it from this week.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    typeOver(input, '4242')
    fireEvent.blur(input)
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)!.value_ccy).toMatch(/^4242/))
  })

  it('does not steal focus when archiving in a reopened week', async () => {
    await toReopenedBalances()
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(async () => expect((await position(1)).is_active).toBe(false))
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Add position' }))
  })

  it('moves focus to Add position after archiving', async () => {
    await toBalances()
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    await waitFor(() => expect(screen.queryByLabelText('Debit card: balance')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add position' })))
  })

  it('clears the row typed state: an invalid cell of an archived row no longer blocks finalizing', async () => {
    await toBalances()
    const input = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    insertAtCaret(input, '1,500')
    fireEvent.blur(input)
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'))
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    await waitFor(() => expect(screen.queryByLabelText('Debit card: balance')).toBeNull())
    fireEvent.click(within(screen.getByRole('list', { name: 'Check-in steps' })).getByRole('button', { name: /Review/ }))
    const finalize = (await screen.findByRole('button', { name: 'Finalize' })) as HTMLButtonElement
    expect(finalize.disabled).toBe(false)
    expect(screen.queryByText(/could not be saved/)).toBeNull()
  })

  it('PATCH ok but the row delete fails: positions and the draft reload and the error says what happened', async () => {
    await toBalances()
    const real = mockApi.deleteItem
    mockApi.deleteItem = async () => {
      throw new Error('the server said no')
    }
    try {
      const dialog = await openEdit('Debit card')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
      const alert = await screen.findByText(/Debit card is archived, but its row could not be removed from this week: the server said no/)
      expect(alert.closest('[role="alert"]') ?? alert).toBeTruthy()
      expect((await position(1)).is_active).toBe(false)
      // The archived position is offered for restoring: the positions reloaded.
      fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
      expect(screen.getByRole('button', { name: 'Restore Debit card' })).toBeTruthy()
      expect(screen.getByLabelText('Debit card: balance')).toBeTruthy() // the row is still in the draft
    } finally {
      mockApi.deleteItem = real
    }
  })
})

describe('restore seeds from last week and the dialog saves through the queue', () => {
  it('restores a position with last week values when it had a row there', async () => {
    await toBalances()
    const previous = (await mockApi.snapshots()).find((s) => s.status === 'final')!
    const last = (await mockApi.snapshot(previous.id)).items.find((i) => i.position_id === 1)!
    const dialog = await openEdit('Debit card')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive position' }))
    await waitFor(() => expect(screen.queryByLabelText('Debit card: balance')).toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore Debit card' }))
    await screen.findByLabelText('Debit card: balance')
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)?.value_ccy).toBe(last.value_ccy))
  })

  it('saves what is typed first, then runs the dialog PATCHes', async () => {
    await toBalances()
    const upsert = vi.spyOn(mockApi, 'upsertItems')
    const patch = vi.spyOn(mockApi, 'updatePosition')
    const input = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    typeOver(input, '12345')
    fireEvent.blur(input)
    const dialog = await openEdit('Debit card')
    fireEvent.change(within(dialog).getByLabelText('Comment (optional)'), { target: { value: 'main card' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await position(1)).comment).toBe('main card'))
    expect(upsert).toHaveBeenCalled()
    expect(upsert.mock.invocationCallOrder[0]).toBeLessThan(patch.mock.invocationCallOrder[0])
    expect((await draftDetail()).items.find((i) => i.position_id === 1)!.value_ccy).toMatch(/^12345/)
  })

  it('Restore archived is a disclosure: aria-expanded and aria-controls point at the list', async () => {
    await toBalances()
    const button = await screen.findByRole('button', { name: 'Restore archived' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.hasAttribute('aria-haspopup')).toBe(false)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toBe(screen.getByRole('list', { name: 'Archived positions' }))
  })
})

describe('adding a bond from the grid (moved from the Positions page)', () => {
  async function openNewBond() {
    await toBalances()
    fireEvent.click(await screen.findByRole('button', { name: 'Add position' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Test bond' } })
    fireEvent.change(within(dialog).getByLabelText('Asset class'), { target: { value: 'bond' } })
    const instrument = (await within(dialog).findByLabelText('Instrument')) as HTMLSelectElement
    fireEvent.change(instrument, { target: { value: [...instrument.options].find((o) => o.textContent?.startsWith('Create a new'))!.value } })
    fireEvent.change(within(dialog).getByLabelText('Ticker'), { target: { value: 'TB1' } })
    fireEvent.change(within(dialog).getByLabelText('Instrument name'), { target: { value: 'Test bond issue' } })
    return { dialog, face: within(dialog).getByLabelText('Face value (optional)') as HTMLInputElement }
  }

  it('1,500 pasted into Face value is shown as is and Add position is blocked with the ambiguity error', async () => {
    const { dialog, face } = await openNewBond()
    const before = (await mockApi.instruments()).length
    insertAtCaret(face, '1,500')
    expect(face.value).toBe('1,500')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    await within(dialog).findByText(/Face value: .*could mean/)
    expect((await mockApi.instruments()).length).toBe(before)
  })

  it('a rejected paste (1000 and a tab) into an empty Face value still blocks Add position, nothing is created', async () => {
    const { dialog, face } = await openNewBond()
    const before = (await mockApi.instruments()).length
    const positions = (await mockApi.positions()).length
    expect(pasteText(face, '1000\t')).toBe(false)
    await within(dialog).findByText(/line breaks or tabs/)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    await within(dialog).findByText(/Face value: /)
    expect((await mockApi.instruments()).length).toBe(before)
    expect((await mockApi.positions()).length).toBe(positions)
  })

  it('10000000 shows 10 000 000 and is created as 10000000', async () => {
    const { dialog, face } = await openNewBond()
    typeKeys(face, '10000000')
    expect(face.value).toBe('10 000 000')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    await waitFor(async () => expect((await mockApi.instruments()).find((i) => i.ticker === 'TB1')?.face_value).toBe('10000000.0000'))
  })
})
