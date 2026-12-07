import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { compareDecimal, decimalSum } from '@/lib/money'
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
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: [`/check-in?step=${step}`] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return invalidate
}

const toggle = (name: string) => screen.findByLabelText(`Counts towards the investment portfolio: ${name}`) as Promise<HTMLInputElement>
const draftDetail = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const position = async (id: number) => (await mockApi.positions({ include_archived: true })).find((p) => p.id === id)!

async function openBalances(step = 'cash', row = 'Debit card: balance') {
  await mockApi.createSnapshot({ date: '2026-11-21' }) // the latest final snapshot is 2026-11-14
  const invalidate = renderApp(step)
  await screen.findByLabelText(row)
  return invalidate
}

describe('Invest toggle on the balance steps', () => {
  it('shows the flag of each row', async () => {
    await openBalances()
    expect((await toggle('Debit card')).checked).toBe(false)
  })

  it('shows the flag of a security on its own step', async () => {
    await openBalances('shares', 'Large Bank shares: price')
    expect((await toggle('Large Bank shares')).checked).toBe(true)
  })

  it('sends only in_invest_portfolio to the position, then reloads the draft, the positions and the plans', async () => {
    const patch = vi.spyOn(mockApi, 'updatePosition')
    const invalidate = await openBalances()
    fireEvent.click(await toggle('Debit card'))
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch).toHaveBeenCalledWith(1, { in_invest_portfolio: true })
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)!.in_invest_portfolio).toBe(true))
    expect((await position(1)).in_invest_portfolio).toBe(true)
    await waitFor(() => expect((screen.getByLabelText('Counts towards the investment portfolio: Debit card') as HTMLInputElement).checked).toBe(true))
    await waitFor(() => expect((screen.getByLabelText('Counts towards the investment portfolio: Debit card') as HTMLInputElement).disabled).toBe(false))
    const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey))
    expect(keys).toContain(JSON.stringify(['plans']))
    expect(keys).toContain(JSON.stringify(['positions']))
    expect(keys.some((k) => k.startsWith('["snapshots"'))).toBe(true)
  })

  it('turns a flag off the same way', async () => {
    const patch = vi.spyOn(mockApi, 'updatePosition')
    await openBalances('shares', 'Large Bank shares: price')
    fireEvent.click(await toggle('Large Bank shares'))
    await waitFor(() => expect(patch).toHaveBeenCalledWith(11, { in_invest_portfolio: false }))
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 11)!.in_invest_portfolio).toBe(false))
  })

  it('shows the new value and marks the control busy while saving, keeping the keyboard focus on it', async () => {
    let finish!: () => void
    const real = mockApi.updatePosition.bind(mockApi)
    vi.spyOn(mockApi, 'updatePosition').mockImplementation((id, body) => new Promise((resolve) => (finish = () => resolve(real(id, body)))))
    await openBalances()
    const box = await toggle('Debit card')
    box.focus()
    fireEvent.click(box)
    await waitFor(() => expect(box.getAttribute('aria-disabled')).toBe('true'))
    expect(box.disabled).toBe(false) // a native disabled would drop the focus
    expect(document.activeElement).toBe(box)
    expect(box.checked).toBe(true) // shown at once
    fireEvent.click(box) // ignored while saving
    expect(box.checked).toBe(true)
    finish()
    await waitFor(() => expect(box.getAttribute('aria-disabled')).toBeNull())
    expect(box.checked).toBe(true)
    expect(document.activeElement).toBe(box)
  })

  it('rolls back and shows an error when the save fails', async () => {
    vi.spyOn(mockApi, 'updatePosition').mockRejectedValueOnce(new ApiError(500, { detail: 'Server said no' }))
    await openBalances()
    const box = await toggle('Debit card')
    fireEvent.click(box)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Could not change the investment flag of Debit card/))
    await waitFor(() => expect(box.getAttribute('aria-disabled')).toBeNull())
    expect(box.checked).toBe(false)
    expect((await position(1)).in_invest_portfolio).toBe(false)
  })

  it('says the flag was saved when only the reload of the week fails', async () => {
    await openBalances()
    const real = mockApi.snapshot.bind(mockApi)
    vi.spyOn(mockApi, 'snapshot').mockImplementation(() => Promise.reject(new ApiError(500, { detail: 'Gateway down' })))
    fireEvent.click(await toggle('Debit card'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/The investment flag of Debit card was saved, but the week could not be reloaded: Gateway down/))
    vi.spyOn(mockApi, 'snapshot').mockImplementation(real)
    expect((await position(1)).in_invest_portfolio).toBe(true)
  })

  it('saves a typed balance first, then the flag, and the typed value survives', async () => {
    await openBalances()
    const order: string[] = []
    const upsert = mockApi.upsertItems.bind(mockApi)
    const patch = mockApi.updatePosition.bind(mockApi)
    vi.spyOn(mockApi, 'upsertItems').mockImplementation((...a) => (order.push('items'), upsert(...a)))
    vi.spyOn(mockApi, 'updatePosition').mockImplementation((...a) => (order.push('position'), patch(...a)))
    const balance = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    fireEvent.focus(balance)
    fireEvent.change(balance, { target: { value: '777' } })
    fireEvent.blur(balance)
    fireEvent.click(await toggle('Debit card'))
    await waitFor(() => expect(order).toEqual(['items', 'position']))
    await waitFor(async () => {
      const row = (await draftDetail()).items.find((i) => i.position_id === 1)!
      expect(row.in_invest_portfolio).toBe(true)
      expect(row.value_ccy).toBe('777.0000')
    })
    await waitFor(() => expect((screen.getByLabelText('Debit card: balance') as HTMLInputElement).value).toBe('777'))
  })

  it('toggles two positions one after the other', async () => {
    const patch = vi.spyOn(mockApi, 'updatePosition')
    await openBalances()
    fireEvent.click(await toggle('Debit card'))
    fireEvent.click(await toggle('Cash dollars'))
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2))
    expect(patch).toHaveBeenNthCalledWith(1, 1, { in_invest_portfolio: true })
    expect(patch).toHaveBeenNthCalledWith(2, 3, { in_invest_portfolio: true })
    await waitFor(async () => {
      const items = (await draftDetail()).items
      expect(items.find((i) => i.position_id === 1)!.in_invest_portfolio).toBe(true)
      expect(items.find((i) => i.position_id === 3)!.in_invest_portfolio).toBe(true)
    })
    await waitFor(() => expect((screen.getByLabelText('Counts towards the investment portfolio: Cash dollars') as HTMLInputElement).checked).toBe(true))
  })

  it('toggles a position that has no row yet, and "Add to this week" then creates the row with that flag', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    await mockApi.deleteItem(draft.id, 1) // Debit card has no row now
    renderApp('cash')
    const box = await toggle('Debit card')
    expect(box.checked).toBe(false) // the position's own flag
    fireEvent.click(box)
    await waitFor(async () => expect((await position(1)).in_invest_portfolio).toBe(true))
    await waitFor(() => expect(box.getAttribute('aria-disabled')).toBeNull())
    const entry = box.closest('li')!
    fireEvent.click(within(entry).getByRole('button', { name: 'Add to this week' }))
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)?.in_invest_portfolio).toBe(true))
  })

  it('works in a reopened week like in a new one: PATCH the position, the reopened row and the totals refresh', async () => {
    const patch = vi.spyOn(mockApi, 'updatePosition')
    const latest = (await mockApi.snapshots())[0]
    await mockApi.reopen(latest.id, { reason: 'fix' })
    renderApp('shares')
    await screen.findByLabelText('Large Bank shares: price')
    const box = await toggle('Large Bank shares')
    expect(box.checked).toBe(true)
    expect(box.disabled).toBe(false)
    fireEvent.click(box)
    await waitFor(() => expect(patch).toHaveBeenCalledWith(11, { in_invest_portfolio: false }))
    await waitFor(async () => expect((await mockApi.snapshot(latest.id)).items.find((i) => i.position_id === 11)?.in_invest_portfolio).toBe(false))
    await waitFor(async () => expect(((await toggle('Large Bank shares')) as HTMLInputElement).checked).toBe(false))
  })

  it('keeps the arrow keys of the numeric cells working and reaches the toggle with ArrowRight', async () => {
    await openBalances()
    const balance = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    balance.focus()
    // Past the last numeric cell of the row: the Invest toggle, then the edit and remove buttons; ArrowLeft goes back.
    fireEvent.keyDown(balance, { key: 'ArrowRight' })
    // The caret must be at the end of the text for the arrow to leave the cell.
    balance.setSelectionRange(balance.value.length, balance.value.length)
    fireEvent.keyDown(balance, { key: 'ArrowRight' })
    const box = await toggle('Debit card')
    expect(document.activeElement).toBe(box)
    fireEvent.keyDown(box, { key: 'ArrowRight' })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Edit Debit card')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove Debit card from this snapshot')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Edit Debit card')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(box)
    fireEvent.keyDown(box, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(balance)
    // Down still moves within the numeric column.
    balance.setSelectionRange(0, 0)
    fireEvent.keyDown(balance, { key: 'ArrowDown' })
    expect(document.activeElement).not.toBe(balance)
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/: balance$/)
  })
})

describe('mock: position flag follows into any open draft, not a final week', () => {
  it('updates the open draft row, not a final week', async () => {
    const final = (await mockApi.snapshots())[0]
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    await mockApi.updatePosition(1, { in_invest_portfolio: true })
    expect((await mockApi.snapshot(draft.id)).items.find((i) => i.position_id === 1)!.in_invest_portfolio).toBe(true)
    expect((await mockApi.snapshot(final.id)).items.find((i) => i.position_id === 1)!.in_invest_portfolio).toBe(false)
  })

  it('follows into a reopened week too (phase 4.4)', async () => {
    const latest = (await mockApi.snapshots())[0]
    await mockApi.reopen(latest.id, { reason: 'fix' })
    await mockApi.updatePosition(11, { in_invest_portfolio: false })
    expect((await mockApi.snapshot(latest.id)).items.find((i) => i.position_id === 11)!.in_invest_portfolio).toBe(false)
    // A later write to the reopened week keeps the flag.
    const saved = await mockApi.upsertItems(latest.id, [{ position_id: 11, qty: '1', price: '2' }])
    expect(saved.items.find((i) => i.position_id === 11)!.in_invest_portfolio).toBe(false)
  })
})

describe('mock: invest-portfolio history', () => {
  it('has manual monthly points dated at the last week of the month, then weekly points, oldest first', async () => {
    const points = await mockApi.historyInvestPortfolio()
    expect(points.map((p) => p.date)).toEqual([...points.map((p) => p.date)].sort())
    const manual = points.filter((p) => p.source === 'manual')
    expect(manual.length).toBeGreaterThan(2)
    const weeks = (await mockApi.snapshots()).filter((s) => s.status === 'final').map((s) => s.date)
    for (const p of manual) {
      const month = p.date.slice(0, 7)
      expect(p.date).toBe(weeks.filter((d) => d.startsWith(month)).sort().pop())
      expect(points.filter((q) => q.date.startsWith(month))).toHaveLength(1) // replaces the month's weekly points
    }
    const weekly = points.filter((p) => p.source === 'snapshot')
    expect(weekly.length).toBeGreaterThan(0)
    expect(weekly[weekly.length - 1].date).toBe(weeks.sort().pop())
  })

  it('sums the flagged rows of a weekly point', async () => {
    const latest = (await mockApi.snapshots())[0]
    const detail = await mockApi.snapshot(latest.id)
    const flagged = detail.items.filter((i) => i.in_invest_portfolio)
    expect(flagged.length).toBeGreaterThan(0)
    const point = (await mockApi.historyInvestPortfolio()).find((p) => p.date === latest.date)!
    expect(compareDecimal(point.value_base, decimalSum(flagged.map((i) => i.value_base)))).toBe(0)
  })
})
