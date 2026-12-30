import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { CheckInPage } from './CheckInPage'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})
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

async function toBalances(stepLabel?: string, row = 'Debit card: balance') {
  renderApp()
  await click('Start week')
  await click('Continue')
  await screen.findByLabelText('Debit card: balance')
  if (stepLabel) fireEvent.click(within(screen.getByRole('list', { name: 'Check-in steps' })).getByRole('button', { name: new RegExp(stepLabel) }))
  await screen.findByLabelText(row)
  await waitFor(() => expect(within(screen.getAllByLabelText(/: currency$/)[0]).getByRole('option', { name: 'USD' })).toBeTruthy())
}

const draftDetail = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const position = async (id: number) => (await mockApi.positions({ include_archived: true })).find((p) => p.id === id)!

function openRename(from = 'Debit card') {
  fireEvent.change(screen.getByLabelText(`${from}: bank`), { target: { value: '__rename_bank__' } })
  return screen.getByRole('dialog', { name: 'Rename bank' })
}

describe('rename a bank from the check-in', () => {
  it('renames it on every position and refreshes the table', async () => {
    await toBalances()
    const dialog = openRename()
    expect((within(dialog).getByLabelText('Current bank name') as HTMLInputElement).value).toBe('Everyday Bank')
    fireEvent.change(within(dialog).getByLabelText('New bank name'), { target: { value: 'Daily Bank' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await position(1)).institution).toBe('Daily Bank')
    expect((await position(10)).institution).toBe('Daily Bank') // the credit card at the same bank
    await waitFor(() => expect((screen.getByLabelText('Debit card: bank') as HTMLSelectElement).value).toBe('Daily Bank'))
    await screen.findByText('All changes saved')
  })

  it('shows the 409 inside the dialog when a position would collide, and changes nothing', async () => {
    const extra = await mockApi.createPosition({ name: 'Debit card', asset_class: 'deposit', ccy: 'RUB', institution: 'Other Bank', return_pct: 100 })
    await toBalances()
    // The table lists Other Bank too: renaming Everyday Bank onto it collides on (Debit card, RUB).
    const dialog = openRename()
    fireEvent.change(within(dialog).getByLabelText('New bank name'), { target: { value: 'Other Bank' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }))
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/Debit card.*already exists at Other Bank/)
    expect(screen.getByRole('dialog', { name: 'Rename bank' })).toBeTruthy()
    expect((await position(1)).institution).toBe('Everyday Bank')
    expect((await position(extra.id)).institution).toBe('Other Bank')
  })

  it('shows the 404 when the bank is already gone', async () => {
    await toBalances()
    await mockApi.renameInstitution({ from_name: 'Wise', to_name: 'Wise Europe' }) // behind the page's back
    const dialog = openRename('Euro account')
    fireEvent.change(within(dialog).getByLabelText('New bank name'), { target: { value: 'Another' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Bank not found')
  })
})

describe('Use existing instrument', () => {
  it('links the position to the instrument that owns the ticker and keeps its quantity and price', async () => {
    await toBalances('Shares', 'Large Bank shares: price')
    const before = (await draftDetail()).items.find((i) => i.position_id === 11)!
    await click('Edit ticker of Large Bank')
    const input = screen.getByLabelText('Large Bank: ticker')
    fireEvent.change(input, { target: { value: 'SRCH' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText(/already exists/)).toBeTruthy()
    expect(screen.getByText('Shared with Search Corp shares')).toBeTruthy()
    await click('Use existing SRCH')

    await waitFor(async () => expect((await position(11)).instrument_id).toBe(2))
    const after = (await draftDetail()).items.find((i) => i.position_id === 11)!
    expect(after.qty).toBe(before.qty)
    expect(after.price).toBe(before.price)
    expect((await mockApi.instruments()).find((i) => i.id === 1)!.ticker).toBe('LBNK') // nothing renamed
    // The row now shows the shared instrument and the editor is closed.
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Edit ticker of Search Corp' })).toHaveLength(2))
    expect(screen.queryByLabelText('Large Bank: ticker')).toBeNull()
  })
})

describe('sorting in the real page', () => {
  it('starts by bank then name and keeps the choice after leaving the step', async () => {
    await toBalances()
    const names = () => screen.getAllByLabelText(/: balance$/).map((el) => el.getAttribute('aria-label')!.replace(': balance', ''))
    // Bank accounts: Alipay, Everyday Bank, Raiffeisen Serbia, RBC, Wise. Then Cash.
    expect(names().slice(0, 5)).toEqual(['Alipay', 'Debit card', 'Current account', 'Chequing', 'Euro account'])
    fireEvent.click(within(screen.getAllByRole('columnheader', { name: 'Name' })[0]).getByRole('button'))
    expect(names().slice(0, 5)).toEqual(['Alipay', 'Chequing', 'Current account', 'Debit card', 'Euro account'])
    expect(JSON.parse(window.localStorage.getItem('wallet.checkin.sort.cash')!)).toEqual({ key: 'name', dir: 'asc' })

    fireEvent.click(within(screen.getByRole('list', { name: 'Check-in steps' })).getByRole('button', { name: /Deposits/ }))
    await screen.findByLabelText('Savings account: balance')
    fireEvent.click(within(screen.getByRole('list', { name: 'Check-in steps' })).getByRole('button', { name: /Bank & Cash/ }))
    await screen.findByLabelText('Debit card: balance')
    expect(screen.getAllByRole('columnheader', { name: 'Name' })[0].getAttribute('aria-sort')).toBe('ascending')
  })
})
