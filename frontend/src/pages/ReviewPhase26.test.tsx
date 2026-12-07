import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { CheckInPage } from './CheckInPage'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

async function renderReview() {
  const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
  // Make one change big enough to be flagged.
  await mockApi.upsertItems(draft.id, [{ position_id: 1, value_ccy: '9999999' }])
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: ['/check-in?step=review'] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return screen.findByRole('table', { name: 'Biggest changes vs last week' })
}

describe('review step: what changed and the trend', () => {
  it('lists the biggest changes first, top 10, and shows all on request', async () => {
    const table = within(await renderReview())
    const bodyRows = () => table.getAllByRole('row').slice(1)
    expect(bodyRows()).toHaveLength(10)
    // The edited position changed the most.
    expect(within(bodyRows()[0]).getByText('Debit card')).toBeTruthy()
    expect(within(bodyRows()[0]).getAllByRole('cell')[2].textContent).toMatch(/^\+₽/) // the name is a row header now, so cells are last, now, change, %
    fireEvent.click(screen.getByRole('button', { name: /Show all \d+/ }))
    expect(bodyRows().length).toBeGreaterThan(10)
    fireEvent.click(screen.getByRole('button', { name: 'Show top 10' }))
    expect(bodyRows()).toHaveLength(10)
  })

  it('flags large changes', async () => {
    const table = within(await renderReview())
    const first = table.getAllByRole('row')[1]
    expect(within(first).getByTestId('large-change')).toBeTruthy()
    expect(within(first).getByText('Large change')).toBeTruthy()
  })

  it('draws the net worth trend with this draft as the last point and a range toggle', async () => {
    await renderReview()
    expect(await screen.findByRole('img', { name: /Net worth over recent weeks, this draft as the last point/ })).toBeTruthy()
    const range = within(screen.getByRole('group', { name: 'Chart range' }))
    expect(range.getByRole('button', { name: '12 weeks' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(range.getByRole('button', { name: '6 months' }))
    expect(range.getByRole('button', { name: '6 months' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(range.getByRole('button', { name: 'All' }))
    expect(range.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/dashed point is this draft/)).toBeTruthy()
  })
})
