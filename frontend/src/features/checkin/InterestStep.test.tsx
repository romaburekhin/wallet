import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { InterestStep } from './InterestStep'

// Made-up mock year 2026: November has a Coupons payout (2,000) and a CNY deposit payout (1,150), 3,150 in all.
afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderStep(date = '2026-11-21') {
  const onBack = vi.fn()
  const onNext = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })}>
      <InterestStep date={date} onBack={onBack} onNext={onNext} />
    </QueryClientProvider>,
  )
  return { onBack, onNext }
}

describe('InterestStep', () => {
  it("lists the check-in month's entries with the month total", async () => {
    renderStep()
    expect(screen.getByRole('heading', { name: 'November 2026: interest received', level: 2 })).toBeTruthy()
    const total = await screen.findByText('Total')
    await waitFor(() => expect(within(total.closest('tr')!).getByText('₽3,150.00')).toBeTruthy())
    expect(screen.getAllByRole('row').length).toBeGreaterThan(2)
  })

  it('adds an entry to that month and the total follows', async () => {
    renderStep()
    fireEvent.click(await screen.findByRole('button', { name: 'Add entry' }))
    const form = within(await screen.findByRole('form', { name: 'Interest entry' }))
    const category = form.getByLabelText('Category') as HTMLSelectElement
    fireEvent.change(category, { target: { value: within(category).getByRole('option', { name: 'Coupons' }).getAttribute('value') } })
    fireEvent.change(form.getByLabelText('Amount'), { target: { value: '100' } })
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    await waitFor(() => expect(within(screen.getByText('Total').closest('tr')!).getByText('₽3,250.00')).toBeTruthy())
    expect((await mockApi.interestEntries(2026, 11)).length).toBe(3)
  })

  it('shows an empty month of another check-in date, ready for a first entry', async () => {
    renderStep('2026-12-05')
    expect(screen.getByRole('heading', { name: 'December 2026: interest received' })).toBeTruthy()
    expect(await screen.findByText('No entries in this month yet.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add entry' })).toBeTruthy()
  })

  it('goes back and on to review', () => {
    const { onBack, onNext } = renderStep()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue to review' }))
    expect(onBack).toHaveBeenCalledOnce()
    expect(onNext).toHaveBeenCalledOnce()
  })
})
