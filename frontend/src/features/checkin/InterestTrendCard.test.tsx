import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { InterestTrendCard } from './InterestTrendCard'

// Made-up mock year 2026 has interest received from March to November and a plan; 2030 has neither.
afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const renderCard = (date: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })}>
      <InterestTrendCard date={date} />
    </QueryClientProvider>,
  )

describe('InterestTrendCard', () => {
  it('charts the check-in year up to the check-in month, with the plan legend', async () => {
    renderCard('2026-11-21')
    expect(await screen.findByRole('img', { name: 'Interest received by month in 2026, Nov so far' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Interest received' })).toBeTruthy()
    expect(await screen.findByRole('list', { name: 'Chart legend' })).toBeTruthy()
  })

  it('is hidden in a year without interest received', async () => {
    renderCard('2030-03-01')
    await mockApi.interestSummary(2030)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole('heading', { name: 'Interest received' })).toBeNull()
  })
})
