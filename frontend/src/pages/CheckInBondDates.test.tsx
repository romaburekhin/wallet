import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { CheckInPage } from './CheckInPage'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-28T12:00:00Z'))
  setMockDelay(0)
  resetMockState()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

const openBonds = () => openStep('bonds', 'Callable bond 2031: price')

async function openStep(step: string, ready: string) {
  await mockApi.createSnapshot({ date: '2026-12-26' })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: [`/check-in?step=${step}`] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  await screen.findByLabelText(ready)
}

/** The visible text of the callable bond's Matures cell. */
const matures = () => {
  const row = screen.getByLabelText('Callable bond 2031: price').closest('tr')!
  return within(row).getAllByRole('cell')[2].querySelector('[aria-hidden]')!.textContent
}

async function refresh() {
  fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
  await screen.findByText(/^Updated/)
}

describe('bond dates after a price refresh', () => {
  it('shows the new MOEX date in the table', async () => {
    await openBonds()
    await waitFor(() => expect(matures()).toBe('Jun 15, 2028call'))
    await refresh()
    await waitFor(() => expect(matures()).toBe('Dec 15, 2028call'))
  })

  it('keeps the dates of a bond whose dates are manual', async () => {
    await mockApi.updateInstrument(8, { call_date: '2028-06-15' })
    await openBonds()
    await waitFor(() => expect(matures()).toBe('Jun 15, 2028call'))
    const reload = vi.spyOn(mockApi, 'instruments')
    await refresh()
    // The reload has answered, so the cell shows what the server holds now.
    await waitFor(() => expect(reload).toHaveBeenCalled())
    await Promise.all(reload.mock.results.map((r) => r.value))
    expect(matures()).toBe('Jun 15, 2028call')
    expect((await mockApi.instruments('bond')).find((i) => i.id === 8)!.call_date).toBe('2028-06-15')
  })
})

describe('a deposit date saved in the position form', () => {
  it('shows in the table without a reload', async () => {
    await openStep('deposits', 'Savings account: balance')
    const shownDate = () => {
      const row = screen.getByLabelText('Savings account: balance').closest('tr')!
      return within(row).getAllByRole('cell')[1].querySelector('[aria-hidden]')!.textContent
    }
    expect(shownDate()).toBe('Jun 15, 2027')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Savings account' }))
    fireEvent.change(await screen.findByLabelText('Maturity date (optional)'), { target: { value: '2028-01-31' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(shownDate()).toBe('Jan 31, 2028'))
  })
})
