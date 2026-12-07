import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { resetMockState, setMockDelay } from '@/api/mocks'
import { PlanPage } from '@/pages/PlanPage'
import { InterestSummaryCard } from './InterestSummaryCard'

// The made-up mock year 2026: Imported entries March to October (88,828 in all), a Dividends payout in July (1,500),
// Coupons (2,000) and a CNY deposit payout (1,150) in November; 93,478 in all.
afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const wrap = (ui: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
)

const texts = (tr: Element) => [...tr.querySelectorAll('th, td')].map((c) => c.textContent)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

describe('InterestSummaryCard', () => {
  it('shows categories by year total with a column per month and a Year column', async () => {
    render(wrap(<InterestSummaryCard year={2026} />))
    const table = await screen.findByRole('table', { name: 'Interest received by category in 2026' })
    expect(screen.getByRole('heading', { name: 'Interest received by category, in rubles' })).toBeTruthy()
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Category', ...MONTHS, 'Year'])
    const rows = [...table.querySelectorAll('tbody tr')]
    expect(rows.map((r) => r.querySelector('th')!.textContent)).toEqual(['Imported', 'Coupons', 'Dividends', 'CNY deposit']) // largest first
    expect(rows.map((r) => r.querySelector('td:last-child')!.textContent)).toEqual(['88,828', '2,000', '1,500', '1,150'])
  })

  it('shows a dash for an empty month and whole rubles', async () => {
    render(wrap(<InterestSummaryCard year={2026} />))
    const table = await screen.findByRole('table')
    const row = (name: string) => texts([...table.querySelectorAll('tbody tr')].find((r) => r.querySelector('th')!.textContent === name)!).slice(1, 13)
    // Whole rubles, rounded from 9,876.50 and 10,000.75; the sr-only text is what a screen reader says for a dash.
    expect(row('Imported')).toEqual(['—no entries', '—no entries', '9,877', '10,250', '10,480', '11,020', '10,001', '12,010', '12,391', '12,800', '—no entries', '—no entries'])
    expect(row('Coupons')[10]).toBe('2,000')
    expect(row('Coupons')[2]).toBe('—no entries')
    expect(table.textContent).not.toMatch(/[.₽]\d/) // no decimals, no currency sign in the cells
    const dash = table.querySelector('td [aria-hidden]')!
    expect(dash.textContent).toBe('—')
  })

  it('has a Total row equal to the month totals', async () => {
    render(wrap(<InterestSummaryCard year={2026} />))
    const table = await screen.findByRole('table')
    const total = table.querySelector('tfoot tr')!
    expect(texts(total)).toEqual(['Total', '—no entries', '—no entries', '9,877', '10,250', '10,480', '11,020', '11,501', '12,010', '12,391', '12,800', '3,150', '—no entries', '93,478'])
  })

  it('is hidden when the year has no entries', async () => {
    const { container } = render(wrap(<InterestSummaryCard year={2030} />))
    await waitFor(() => expect(container.querySelector('section')).toBeNull())
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/Interest received by category/)).toBeNull()
  })

  it('sits under the plan table, and follows an entry that is deleted in the month dialog', async () => {
    render(wrap(<PlanPage />))
    const summary = await screen.findByRole('table', { name: 'Interest received by category in 2026' })
    const plan = document.querySelector('table[class*="min-w-[44rem]"]:not([aria-label])')!
    expect(plan.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // No other card sits between them.
    expect(screen.getByRole('heading', { name: 'Portfolio dynamics' }).closest('section')!.nextElementSibling).toBe(summary.closest('section'))

    fireEvent.click(within(document.querySelector<HTMLElement>('tr[data-month="11"]')!).getByRole('button', { name: 'Nov interest received, ₽3,150, open entries' }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.click(await dialog.findByRole('button', { name: 'Delete Coupons entry of Nov 3' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm delete of Coupons entry of Nov 3' }))
    await waitFor(() => expect([...summary.querySelectorAll('tbody tr th')].map((c) => c.textContent)).toEqual(['Imported', 'Dividends', 'CNY deposit']))
    expect(texts(summary.querySelector('tfoot tr')!).at(-1)).toBe('91,478')
  })

  it('opens a month from its header and from its Total cell on the Plan page', async () => {
    render(wrap(<PlanPage />))
    const summary = within(await screen.findByRole('table', { name: 'Interest received by category in 2026' }))
    fireEvent.click(summary.getByRole('button', { name: 'Jul, open interest entries' }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('heading', { name: 'July 2026: interest received' })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(summary.getByRole('button', { name: 'Nov total 3,150, open interest entries' }))
    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'November 2026: interest received' })).toBeTruthy()
  })

  it('opens an empty month too, so its first entry can be added from here', async () => {
    render(wrap(<PlanPage />))
    const summary = within(await screen.findByRole('table', { name: 'Interest received by category in 2026' }))
    fireEvent.click(summary.getByRole('button', { name: 'Dec total no entries, open interest entries' }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('heading', { name: 'December 2026: interest received' })).toBeTruthy()
    expect(await dialog.findByRole('button', { name: 'Add entry' })).toBeTruthy()
  })

  it('has no buttons without a month handler', async () => {
    render(wrap(<InterestSummaryCard year={2026} />))
    const table = await screen.findByRole('table')
    expect(within(table).queryAllByRole('button')).toHaveLength(0)
  })

})
