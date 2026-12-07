import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { insertOver, typeOver } from '@/test/typing'
import { PlanPage } from './PlanPage'

// All numbers come from the made-up mock plan.
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PlanPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const pressed = () => within(screen.getByRole('group', { name: 'Plan year' })).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true')
const rowOf = (month: number) => document.querySelector<HTMLElement>(`tr[data-month="${month}"]`)!

/** Opens a cell, types, and saves with Enter. */
async function edit(month: number, name: RegExp, label: string, text: string) {
  fireEvent.click(within(rowOf(month)).getByRole('button', { name }))
  const input = screen.getByLabelText(label) as HTMLInputElement
  if (text === '') insertOver(input, '')
  else typeOver(input, text)
  fireEvent.keyDown(input, { key: 'Enter' })
}

describe('PlanPage', () => {
  it('opens the year of the latest final snapshot and shows the parameters in percent', async () => {
    renderPage()
    await screen.findByLabelText('Annual rate (%)')
    expect(pressed().map((b) => b.textContent)).toEqual(['2026'])
    expect((screen.getByLabelText('Annual rate (%)') as HTMLInputElement).value).toBe('12')
    expect((screen.getByLabelText('Tax on interest (%)') as HTMLInputElement).value).toBe('0') // tax_factor 1
    expect((screen.getByLabelText('Start value (₽)') as HTMLInputElement).value).toBe('1 000 000')
  })

  it('has one chart card titled "Plan and actual portfolio" and a table card titled "Portfolio dynamics"', async () => {
    renderPage()
    await screen.findByLabelText('Annual rate (%)')
    expect(screen.getAllByText('Plan and actual portfolio')).toHaveLength(1)
    expect(screen.getByText('Portfolio dynamics')).toBeTruthy()
    expect(screen.queryByText('Plan and actual value')).toBeNull()
    expect(screen.queryByText(/^Months of /)).toBeNull()
    expect(screen.getByRole('tab', { name: 'Portfolio' }).getAttribute('aria-selected')).toBe('true')
  })

  it('switches year and shows tax_factor 0.87 as 13 percent', async () => {
    renderPage()
    await screen.findByLabelText('Annual rate (%)')
    fireEvent.click(screen.getByRole('button', { name: '2027' }))
    await waitFor(() => expect((screen.getByLabelText('Tax on interest (%)') as HTMLInputElement).value).toBe('13'))
  })

  it('saves changed parameters as fractions, and refuses a rate above 100 percent', async () => {
    const put = vi.spyOn(mockApi, 'putPlan')
    renderPage()
    const rate = (await screen.findByLabelText('Annual rate (%)')) as HTMLInputElement
    typeOver(rate, '120')
    fireEvent.click(screen.getByRole('button', { name: 'Save parameters' }))
    expect(screen.getByRole('alert').textContent).toMatch(/cannot be above 100%/)
    expect(put).not.toHaveBeenCalled()
    typeOver(rate, '12.5')
    fireEvent.click(screen.getByRole('button', { name: 'Save parameters' }))
    await waitFor(async () => expect((await mockApi.plan(2026)).annual_rate).toBe('0.125000'))
  })

  it('gives the table the plan rate and the latest fact month: yields are coloured, the Total shows the latest value', async () => {
    renderPage()
    await screen.findByLabelText('Annual rate (%)')
    const yields = [...document.querySelectorAll<HTMLElement>('tbody tr td:nth-child(10) span[title]')]
    expect(yields.length).toBeGreaterThan(0)
    for (const y of yields) {
      expect(y.title).toBe('Plan rate 12.0%') // 12% with no tax
      expect(y.className).toMatch(/text-(positive|negative)/)
    }
    // The latest fact is November's snapshot value.
    const total = screen.getByText('Total').closest('tr') as HTMLTableRowElement
    expect(total.cells[5].textContent).toBe('1,654,321')
    expect(total.cells[6].textContent).toMatch(/^[+-][\d,]+\(/)
  })

  it('updates the vs plan cell from the PUT response', async () => {
    renderPage()
    await screen.findByLabelText('Annual rate (%)')
    await edit(12, /^Dec actual, empty/, 'Dec actual', '1700000')
    // December plan end is 1,705,166.7635, so the difference is -5,166.76.
    await waitFor(() => expect(within(rowOf(12)).getByText(/-5,167/)).toBeTruthy())
    expect(within(rowOf(12)).getByText('manual')).toBeTruthy()
  })

  it('completes a month from the latest data: a second save keeps the first, and a snapshot month sends no actual', async () => {
    const put = vi.spyOn(mockApi, 'putPlanMonth')
    renderPage()
    await screen.findByLabelText('Annual rate (%)')

    await edit(1, /^Jan actual/, 'Jan actual', '100000')
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    expect(put).toHaveBeenLastCalledWith(2026, 1, { contribution: '0.0000', portfolio_fact: '100000' })

    // Clearing the January override must keep the actual saved a moment ago (not the older rendered one).
    await edit(1, /^Jan contribution/, 'Jan contribution', '')
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(put).toHaveBeenLastCalledWith(2026, 1, { contribution: null, portfolio_fact: '100000.0000' })

    // November's actual comes from a snapshot: it is not turned into a manual value by a contribution edit.
    await edit(11, /^Nov contribution/, 'Nov contribution', '60000')
    await waitFor(() => expect(put).toHaveBeenCalledTimes(3))
    expect(put).toHaveBeenLastCalledWith(2026, 11, { contribution: '60000', portfolio_fact: null })
    await waitFor(() => expect(within(rowOf(11)).getByText('as of Nov 16')).toBeTruthy())
  })

  it('refreshes the invest-portfolio history after a month is saved (a manual fact is a point on that line)', async () => {
    const client = renderPage()
    await screen.findByLabelText('Annual rate (%)')
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await edit(12, /^Dec actual, empty/, 'Dec actual', '1700000')
    await waitFor(() => expect(invalidate.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))).toContain(JSON.stringify(['history', 'invest-portfolio'])))
  })

  it('adds next year\'s plan from the form', async () => {
    await mockApi.deletePlan(2027)
    renderPage()
    await screen.findByLabelText('Annual rate (%)')
    fireEvent.click(screen.getByRole('button', { name: 'Add plan' }))
    const dialog = within(screen.getByRole('dialog'))
    expect((dialog.getByLabelText('Year') as HTMLInputElement).value).toBe('2027')
    typeOver(dialog.getByLabelText('Start value (₽)') as HTMLInputElement, '2000000')
    typeOver(dialog.getByLabelText('Tax on interest (%)') as HTMLInputElement, '13')
    fireEvent.click(dialog.getByRole('button', { name: 'Create plan' }))
    await waitFor(() => expect(pressed().map((b) => b.textContent)).toEqual(['2027']))
    expect((await mockApi.plan(2027)).tax_factor).toBe('0.870000')
  })

  it('refuses a year that already has a plan without sending anything, and drops the message when the year changes', async () => {
    const put = vi.spyOn(mockApi, 'putPlan')
    renderPage()
    await screen.findByLabelText('Annual rate (%)')
    fireEvent.click(screen.getByRole('button', { name: 'Add plan' }))
    const dialog = within(screen.getByRole('dialog'))
    const year = dialog.getByLabelText('Year') as HTMLInputElement
    fireEvent.change(year, { target: { value: '2026' } })
    typeOver(dialog.getByLabelText('Start value (₽)') as HTMLInputElement, '1000')
    fireEvent.click(dialog.getByRole('button', { name: 'Create plan' }))
    expect(dialog.getByRole('alert').textContent).toBe('A plan for 2026 already exists.')
    expect(put).not.toHaveBeenCalled()
    fireEvent.change(year, { target: { value: '2028' } })
    expect(dialog.queryByRole('alert')).toBeNull()
  })
})
