import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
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

const draftDetail = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const position = async (id: number) => (await mockApi.positions({ include_archived: true })).find((p) => p.id === id)!

describe('check-in without cash flows', () => {
  it('has the ten steps and no cash flows anywhere', async () => {
    renderApp()
    await click('Start week')
    const steps = within(await screen.findByRole('list', { name: 'Check-in steps' }))
    const buttons = steps.getAllByRole('button')
    expect(buttons.map((b) => b.textContent?.replace(/^\d+/, ''))).toEqual(['Rates', 'Bank & Cash', 'Deposits', 'Receivables', 'Shares', 'Bonds', 'Funds', 'Crypto', 'Interest', 'Review'])
    expect(screen.queryByText(/cash flow/i)).toBeNull()
    expect('cashFlows' in mockApi).toBe(false)
    await click('Continue')
    expect(await screen.findByRole('button', { name: 'Next: Deposits' })).toBeTruthy()
    expect(screen.queryByText(/cash flow/i)).toBeNull()
  })
})

describe('currency and bank in the balances table', () => {
  it('changes the currency of a non-security through its position and keeps the number', async () => {
    await toBalances()
    const before = (await draftDetail()).items.find((i) => i.position_id === 1)!
    fireEvent.change(screen.getByLabelText('Debit card: currency'), { target: { value: 'USD' } })
    // Nothing happens until it is confirmed: an arrow key on the select can never change a currency by itself.
    const dialog = await screen.findByRole('dialog', { name: /Change the currency of Debit card/ })
    expect((await position(1)).ccy).toBe('RUB')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change currency' }))
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)!.ccy).toBe('USD'))
    const after = (await draftDetail()).items.find((i) => i.position_id === 1)!
    expect(after.value_ccy).toBe(before.value_ccy)
    expect(after.value_base).not.toBe(before.value_base) // revalued
    expect((await position(1)).ccy).toBe('USD')
    await waitFor(() => expect((screen.getByLabelText('Debit card: currency') as HTMLSelectElement).value).toBe('USD'))
    await screen.findByText('All changes saved')
  })

  it('asks before changing the currency of a security, then changes the instrument for every position', async () => {
    await toBalances('Shares', 'Large Bank shares: price')
    // Securities show the instrument name and ticker.
    const row = within(screen.getByText('LBNK').closest('tr')!)
    expect(row.getAllByText('Large Bank').some((el) => el.tagName === 'SPAN')).toBe(true) // the Name cell, not the bank option
    const second = await mockApi.createPosition({ name: 'Large Bank ADR', asset_class: 'share', ccy: 'RUB', instrument_id: 1, return_pct: 100 })

    fireEvent.change(screen.getByLabelText('Large Bank shares: currency'), { target: { value: 'USD' } })
    const dialog = await screen.findByRole('dialog', { name: /Change the currency of Large Bank/ })
    expect(dialog.textContent).toMatch(/for every position holding it/)
    expect((await position(11)).ccy).toBe('RUB') // nothing yet

    fireEvent.click(within(dialog).getByRole('button', { name: 'Change currency' }))
    await waitFor(async () => expect((await mockApi.instruments()).find((i) => i.id === 1)!.ccy).toBe('USD'))
    expect((await position(11)).ccy).toBe('USD')
    expect((await position(second.id)).ccy).toBe('USD')
    const item = (await draftDetail()).items.find((i) => i.position_id === 11)!
    expect(item.ccy).toBe('USD')
    await screen.findByText('All changes saved')
  })

  it('cancelling the confirmation changes nothing', async () => {
    await toBalances('Shares', 'Large Bank shares: price')
    fireEvent.change(screen.getByLabelText('Large Bank shares: currency'), { target: { value: 'USD' } })
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await mockApi.instruments()).find((i) => i.id === 1)!.ccy).toBe('RUB')
    expect((screen.getByLabelText('Large Bank shares: currency') as HTMLSelectElement).value).toBe('RUB')
  })

  it('shows no bank dropdown for cash, receivables and liabilities, and lists known banks sorted', async () => {
    await toBalances()
    expect(screen.getByLabelText('Cash dollars: balance')).toBeTruthy()
    expect(screen.queryByLabelText('Cash dollars: bank')).toBeNull()
    const select = screen.getByLabelText('Debit card: bank') as HTMLSelectElement
    const names = [...select.options].map((o) => o.textContent)
    expect(names[0]).toBe('None')
    expect(names.slice(-2)).toEqual(['Add new bank…', 'Rename bank…'])
    const banks = names.slice(1, -2) as string[]
    expect(banks).toEqual([...banks].sort((a, b) => a.localeCompare(b)))
    expect(banks).toContain('Wise')
  })

  it('shows no bank dropdown for receivables and liabilities', async () => {
    await toBalances('Receivables', 'Mortgage: balance')
    expect(screen.getByLabelText('Loan to Alex: balance')).toBeTruthy()
    expect(screen.queryByLabelText('Loan to Alex: bank')).toBeNull()
    expect(screen.queryByLabelText('Mortgage: bank')).toBeNull()
  })

  it('picks a known bank, adds a new one inline, and clears the bank', async () => {
    await toBalances()
    fireEvent.change(screen.getByLabelText('Debit card: bank'), { target: { value: 'Wise' } })
    await waitFor(async () => expect((await position(1)).institution).toBe('Wise'))

    const select = screen.getByLabelText('Debit card: bank') as HTMLSelectElement
    const addNew = [...select.options].find((o) => o.textContent === 'Add new bank…')!
    fireEvent.change(select, { target: { value: addNew.value } })
    const input = await screen.findByLabelText('Debit card: bank: new bank name')
    fireEvent.change(input, { target: { value: '  Zeta Bank ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save new bank' }))
    await waitFor(async () => expect((await position(1)).institution).toBe('Zeta Bank'))
    // The new bank is now a known option on other rows too.
    await waitFor(() => expect([...(screen.getByLabelText('Euro account: bank') as HTMLSelectElement).options].map((o) => o.textContent)).toContain('Zeta Bank'))

    fireEvent.change(screen.getByLabelText('Debit card: bank'), { target: { value: '' } })
    await waitFor(async () => expect((await position(1)).institution).toBeNull())
  })

  it('a rejected change shows the error and keeps what was typed', async () => {
    await toBalances()
    const card = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '555' } })
    const original = mockApi.updatePosition
    mockApi.updatePosition = async () => {
      throw new Error('No such currency')
    }
    try {
      fireEvent.change(screen.getByLabelText('Euro account: currency'), { target: { value: 'USD' } })
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Change currency' }))
      await screen.findByText(/No such currency/)
      expect(card.value).toBe('555')
    } finally {
      mockApi.updatePosition = original
    }
    fireEvent.blur(card)
    await screen.findByText(/All changes saved|Saving/)
  })
})

describe('add position in the check-in', () => {
  it('creates the position and adds it to the draft through the editor queue, after typed edits', async () => {
    await toBalances()
    let running = 0
    let overlap = 0
    const sent: string[] = []
    const original = mockApi.upsertItems
    mockApi.upsertItems = async (id, inputs) => {
      running += 1
      overlap = Math.max(overlap, running)
      sent.push(inputs.map((i) => i.position_id).join(','))
      try {
        await new Promise((r) => setTimeout(r, 20))
        return await original(id, inputs)
      } finally {
        running -= 1
      }
    }
    try {
      const card = screen.getByLabelText('Debit card: balance') as HTMLInputElement
      fireEvent.focus(card)
      fireEvent.change(card, { target: { value: '321' } })
      fireEvent.blur(card)

      fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
      const dialog = await screen.findByRole('dialog', { name: 'Add a position' })
      fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Travel wallet' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))

      const created = await waitFor(async () => {
        const p = (await mockApi.positions()).find((x) => x.name === 'Travel wallet')
        expect(p).toBeTruthy()
        return p!
      })
      await waitFor(async () => expect((await draftDetail()).items.some((i) => i.position_id === created.id)).toBe(true))
      expect((await draftDetail()).items.find((i) => i.position_id === created.id)!.value_ccy).toBe('0.0000')
      // The typed edit is not lost, and the two saves never ran at the same time.
      await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)!.value_ccy).toBe('321.0000'))
      // In order: the typed number first, then the new row. Never at the same time.
      expect(sent.indexOf('1')).toBeGreaterThanOrEqual(0)
      expect(sent.indexOf('1')).toBeLessThan(sent.indexOf(String(created.id)))
      expect(overlap).toBe(1)
      await screen.findByLabelText('Travel wallet: balance')
    } finally {
      mockApi.upsertItems = original
    }
  })

  it('can create a security with a new instrument and shows its Cyrillic name', async () => {
    await toBalances('Shares', 'Large Bank shares: price')
    const name = '\u0421\u0431\u0435\u0440 \u0431\u0430\u043d\u043a'
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a position' })
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Broker shares' } })
    fireEvent.change(within(dialog).getByLabelText('Asset class'), { target: { value: 'share' } })
    fireEvent.change(await within(dialog).findByLabelText('Instrument'), { target: { value: 'new' } })
    fireEvent.change(within(dialog).getByLabelText('Ticker'), { target: { value: 'SBER' } })
    fireEvent.change(within(dialog).getByLabelText('Instrument name'), { target: { value: name } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    expect(await screen.findByText(name)).toBeTruthy()
    expect(screen.getByText('SBER')).toBeTruthy()
    await act(async () => undefined)
  })
})

describe('typed numbers and currency changes', () => {
  it('saves a number typed in a row first, then revalues it at the new currency', async () => {
    await toBalances()
    const card = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '777' } })
    fireEvent.blur(card)
    fireEvent.change(screen.getByLabelText('Debit card: currency'), { target: { value: 'USD' } })
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Change currency' }))
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)!.ccy).toBe('USD'))
    const item = (await draftDetail()).items.find((i) => i.position_id === 1)!
    expect(item.value_ccy).toBe('777.0000') // not lost, and kept as typed
    expect(item.fx_rate).not.toBe('1.00000000') // revalued
    await waitFor(() => expect((screen.getByLabelText('Debit card: balance') as HTMLInputElement).value).toBe('777'))
  })

  it('a reopened week shows the currency read-only', async () => {
    const latest = (await mockApi.snapshots())[0]
    await mockApi.reopen(latest.id, { reason: 'fix' })
    renderApp()
    await click('Continue')
    await screen.findByLabelText('Debit card: balance')
    expect(screen.queryByLabelText('Debit card: currency')).toBeNull()
    expect(screen.getAllByTitle(/edit the position to change it from the next week/).length).toBeGreaterThan(0)
  })

  it('explains a currency change rejected for a missing rate', async () => {
    await toBalances()
    const original = mockApi.updatePosition
    mockApi.updatePosition = async () => {
      throw new ApiError(422, { detail: 'No FX rate for CAD' })
    }
    try {
      fireEvent.change(screen.getByLabelText('Euro account: currency'), { target: { value: 'CAD' } })
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Change currency' }))
      await screen.findByText(/Refresh from CBR/)
    } finally {
      mockApi.updatePosition = original
    }
  })
})
