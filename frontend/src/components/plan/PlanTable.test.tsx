import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { components } from '@/api/schema'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { insertOver, typeOver } from '@/test/typing'
import { PlanTable } from './PlanTable'

type Data = components['schemas']['PlanVsActual']

// All numbers come from the made-up mock plan.
afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderTable(data: Data, onSave = vi.fn().mockResolvedValue(undefined)) {
  render(
    <PlanTable
      rows={data.months}
      totals={{ contributions: data.total_contributions, planInterest: data.total_plan_interest, interestFact: data.total_interest_fact }}
      onSave={onSave}
    />,
  )
  return onSave
}

const rowOf = (month: number) => document.querySelector<HTMLTableRowElement>(`tr[data-month="${month}"]`)!
const press = (el: HTMLElement, key: string) => fireEvent.keyDown(el, { key })

describe('PlanTable', () => {
  it('marks an overridden contribution and not the default ones', async () => {
    renderTable(await mockApi.planVsActual(2026))
    expect(within(rowOf(1)).getByText('override')).toBeTruthy() // January is overridden to 0
    expect(within(rowOf(2)).queryByText('override')).toBeNull()
    expect(within(rowOf(1)).getByRole('button', { name: 'Jan contribution, ₽0' })).toBeTruthy()
  })

  it('names each editable cell with its value, or "empty"', async () => {
    renderTable(await mockApi.planVsActual(2026))
    expect(within(rowOf(3)).getByRole('button', { name: 'Mar actual, ₽1,134,501' })).toBeTruthy() // 1134500.5 shown without decimals
    expect(within(rowOf(3)).getByRole('button', { name: 'Mar contribution, ₽50,000' })).toBeTruthy()
    expect(within(rowOf(12)).getByRole('button', { name: 'Dec actual, empty' })).toBeTruthy()
  })

  it('shows a manual actual as editable and marked, a snapshot actual as plain text with its date', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const mar = rowOf(3)
    expect(within(mar).getByText('manual')).toBeTruthy()
    expect(within(mar).getByRole('button', { name: /^Mar actual, / }).textContent).toBe('1,134,501')
    const nov = rowOf(11)
    expect(within(nov).getByText('as of Nov 16')).toBeTruthy()
    expect(within(nov).getByText('1,654,321')).toBeTruthy()
    expect(within(nov).queryByRole('button', { name: /^Nov actual/ })).toBeNull()
    expect(within(nov).queryByText('manual')).toBeNull()
  })

  it('lets an empty actual be typed in, which saves it as a manual value', async () => {
    const onSave = renderTable(await mockApi.planVsActual(2026))
    fireEvent.click(within(rowOf(12)).getByRole('button', { name: 'Dec actual, empty' }))
    const input = screen.getByLabelText('Dec actual') as HTMLInputElement
    typeOver(input, '1700000')
    press(input, 'Enter')
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave).toHaveBeenCalledWith(12, { portfolio_fact: '1700000' })
  })

  it('sends only the edited field; the caller completes the month', async () => {
    const onSave = renderTable(await mockApi.planVsActual(2026))
    fireEvent.click(within(rowOf(3)).getByRole('button', { name: /^Mar actual/ }))
    const input = screen.getByLabelText('Mar actual') as HTMLInputElement
    expect(input.value).toBe('1 134 500.5')
    typeOver(input, '1200000.5')
    press(input, 'Enter')
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave).toHaveBeenCalledWith(3, { portfolio_fact: '1200000.5' })
  })

  it('clearing an override sends a null contribution', async () => {
    const onSave = renderTable(await mockApi.planVsActual(2026))
    fireEvent.click(within(rowOf(1)).getByRole('button', { name: /^Jan contribution/ }))
    const input = screen.getByLabelText('Jan contribution') as HTMLInputElement
    insertOver(input, '')
    press(input, 'Enter')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(1, { contribution: null }))
  })

  it('does not save an unchanged value', async () => {
    const onSave = renderTable(await mockApi.planVsActual(2026))
    fireEvent.click(within(rowOf(3)).getByRole('button', { name: /^Mar actual/ }))
    press(screen.getByLabelText('Mar actual'), 'Enter')
    await waitFor(() => expect(screen.queryByLabelText('Mar actual')).toBeNull())
    expect(onSave).not.toHaveBeenCalled()
  })

  it('returns focus to the cell after Escape and after an Enter save, but not after a blur save', async () => {
    const onSave = renderTable(await mockApi.planVsActual(2026))
    const cell = (month: number, field: string) => within(rowOf(month)).getByRole('button', { name: new RegExp(`^${field}`) })

    fireEvent.click(cell(4, 'Apr actual'))
    const escaped = screen.getByLabelText('Apr actual') as HTMLInputElement
    typeOver(escaped, '1')
    press(escaped, 'Escape')
    expect(onSave).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(cell(4, 'Apr actual')))

    fireEvent.click(cell(5, 'May actual'))
    const entered = screen.getByLabelText('May actual') as HTMLInputElement
    typeOver(entered, '2')
    press(entered, 'Enter')
    await waitFor(() => expect(document.activeElement).toBe(cell(5, 'May actual')))

    fireEvent.click(cell(6, 'Jun actual'))
    const blurred = screen.getByLabelText('Jun actual') as HTMLInputElement
    typeOver(blurred, '3')
    fireEvent.blur(blurred)
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByLabelText('Jun actual')).toBeNull())
    expect(document.activeElement).not.toBe(cell(6, 'Jun actual'))
  })

  it('shows one alert when a save fails and keeps the field open', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Server said no'))
    renderTable(await mockApi.planVsActual(2026), onSave)
    fireEvent.click(within(rowOf(3)).getByRole('button', { name: /^Mar actual/ }))
    const input = screen.getByLabelText('Mar actual') as HTMLInputElement
    typeOver(input, '5')
    press(input, 'Enter')
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1))
    expect(screen.getByRole('alert').textContent).toMatch(/Could not save Mar: Server said no/)
    expect(screen.getByLabelText('Mar actual')).toBeTruthy()
  })

  it('has a totals row for contributions, plan interest and interest fact', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const total = screen.getByText('Total').closest('tr')!
    expect(within(total).getByText('550,000')).toBeTruthy()
    expect(within(total).getByText('93,478')).toBeTruthy()
  })
})

describe('PlanTable layout', () => {
  it('groups the columns into Plan and Actual, starting the Plan group with Plan start', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const headers = screen.getAllByRole('columnheader')
    const groups = headers.filter((h) => h.hasAttribute('colspan'))
    expect(groups.map((h) => [h.textContent, h.getAttribute('colspan')])).toEqual([
      ['Plan, ₽ group, in rubles', '5'],
      ['Actual, ₽ group, in rubles', '5'],
    ])
    const columns = headers.filter((h) => !h.hasAttribute('colspan'))
    expect(columns.map((h) => h.textContent)).toEqual(['Month', 'Plan start', 'Contribution', 'Interest', 'Plan end', 'Fact', 'vs plan', 'Interest received', 'Interest vs plan', 'Annual yield'])
    expect(screen.queryByText('Value')).toBeNull()
  })

  it('explains the Actual columns in tooltips', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const title = (text: string) => screen.getByRole('columnheader', { name: text }).title
    expect(title('Fact')).toBe("Investment portfolio value at the month's last check-in, or the value typed in")
    expect(title('vs plan')).toBe('Fact minus plan end')
    expect(title('Interest received')).toBe('Interest, coupons and dividends received this month: the sum of its entries')
    expect(title('Interest vs plan')).toBe('Interest received minus planned interest')
    expect(title('Annual yield')).toBe("Interest received ÷ previous month's fact × 12; green when at or above the plan rate after tax")
  })

  it('puts a vertical divider on the first Actual column of every row and none inside the groups', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const divided = (tr: HTMLTableRowElement) => [...tr.cells].map((c) => /\bborder-l\b/.test(c.className))
    for (const tr of document.querySelectorAll<HTMLTableRowElement>('thead tr:nth-child(2), tbody tr, tfoot tr')) {
      expect(divided(tr)).toEqual([false, false, false, false, false, true, false, false, false, false])
    }
  })

  it('shows the overrides and manual values as a dot with a tooltip and screen-reader text, not as a second line', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const jan = within(rowOf(1)).getByText('override').closest('[data-marker]') as HTMLElement
    expect(jan.getAttribute('data-marker')).toBe('override')
    expect(jan.title).toMatch(/Overrides the plan's monthly contribution/)
    expect(jan.querySelector('.sr-only')!.textContent).toBe('override')
    const mar = within(rowOf(3)).getByText('manual').closest('[data-marker]') as HTMLElement
    expect(mar.title).toMatch(/Typed in by hand/)
    const nov = within(rowOf(11)).getByText('as of Nov 16').closest('[data-marker]') as HTMLElement
    expect(nov.title).toMatch(/Nov 16 snapshot/)
    // The marker sits in the same cell as its number, with no block-level element between them.
    const cell = jan.closest('td')!
    expect(cell.querySelector('.block, br, .flex-col')).toBeNull()
    expect(within(cell).getByRole('button', { name: 'Jan contribution, ₽0' })).toBeTruthy()
  })

  it('keeps the difference and its percent on one line, the percent muted', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const cell = rowOf(3).cells[6]
    expect(cell.textContent).toMatch(/^[+\-−][\d,]+\([+\-−][\d.]+%\)$/)
    const pct = cell.querySelector('.text-xs') as HTMLElement
    expect(pct.className).toMatch(/text-muted-foreground/)
    expect(cell.querySelector('.block, br, .flex-col')).toBeNull()
    // The interest fact and its difference are separate cells; the difference has no percent.
    expect(rowOf(3).cells[7].textContent).toMatch(/^[\d,]+$/)
    expect(rowOf(3).cells[8].textContent).toMatch(/^[+\-−][\d,]+$/)
  })

  it('highlights the current month and mutes the Actual side of later months, in the current year only', async () => {
    const data = await mockApi.planVsActual(2026)
    renderTable(data) // no year: nothing is highlighted
    expect(document.querySelectorAll('[data-phase="current"]')).toHaveLength(0)
    cleanup()
    render(<PlanTable year={2026} today="2026-11-18" rows={data.months} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} onSave={vi.fn()} />)
    expect(document.querySelectorAll('[data-phase="current"]')).toHaveLength(1)
    expect(rowOf(11).getAttribute('aria-current')).toBe('date')
    expect(rowOf(11).className).toMatch(/bg-primary/)
    expect(rowOf(10).getAttribute('data-phase')).toBe('past')
    expect(rowOf(12).getAttribute('data-phase')).toBe('future')
    expect(rowOf(12).cells[5].className).toMatch(/text-muted-foreground/) // Actual
    expect(rowOf(12).cells[4].className).not.toMatch(/text-muted-foreground/) // Plan end stays
    expect(rowOf(10).cells[5].className).not.toMatch(/text-muted-foreground/)
    cleanup()
    // Another year: all past, or all future.
    render(<PlanTable year={2025} today="2026-11-18" rows={data.months} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} onSave={vi.fn()} />)
    expect(document.querySelectorAll('[data-phase="past"]')).toHaveLength(12)
    cleanup()
    render(<PlanTable year={2027} today="2026-11-18" rows={data.months} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} onSave={vi.fn()} />)
    expect(document.querySelectorAll('[data-phase="future"]')).toHaveLength(12)
  })

  it('puts the currency in the group headers only, and keeps cells free of the sign', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const groups = screen.getAllByRole('columnheader').filter((h) => h.hasAttribute('colspan'))
    expect(groups.map((h) => h.textContent)).toEqual(['Plan, ₽ group, in rubles', 'Actual, ₽ group, in rubles'])
    // The sign is hidden from the accessible name, which stays "Plan group" / "Actual group".
    expect(groups.map((h) => h.querySelector('[aria-hidden]')!.textContent)).toEqual([', ₽', ', ₽'])
    for (const tr of document.querySelectorAll('tbody tr, tfoot tr')) expect(tr.textContent).not.toContain('₽')
    expect(rowOf(1).cells[2].textContent).toBe('override0') // plain digits, the marker only has sr text
  })
})

// A made-up year: plan end is month x 100,000 and the plan interest is 10,000 every month.
function row(month: number, over: Partial<components['schemas']['PlanMonthRow']> = {}): components['schemas']['PlanMonthRow'] {
  return {
    month,
    plan_start: '0',
    contribution: '50000',
    contribution_overridden: false,
    plan_interest: '10000',
    plan_end: String(month * 100000),
    portfolio_fact: null,
    portfolio_fact_source: null,
    fact_date: null,
    portfolio_diff: null,
    interest_fact: null,
    interest_diff: null,
    annualized_yield: null,
    ...over,
  }
}

const made = Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
  if (m === 1) return row(m, { portfolio_fact: '110000', portfolio_fact_source: 'manual', portfolio_diff: '10000', interest_fact: '12000', interest_diff: '2000', annualized_yield: '0.150000' })
  if (m === 2) return row(m, { portfolio_fact: '190000', portfolio_fact_source: 'manual', portfolio_diff: '-10000', interest_fact: '9000', interest_diff: '-1000', annualized_yield: '0.180000' })
  if (m === 3) return row(m, { portfolio_fact: '330000', portfolio_fact_source: 'manual', portfolio_diff: '30000', interest_fact: '8000', interest_diff: '-2000', annualized_yield: '0.100000' })
  return row(m)
})

function renderMade(onSave = vi.fn().mockResolvedValue(undefined)) {
  render(
    <PlanTable
      rows={made}
      totals={{ contributions: '600000', planInterest: '120000', interestFact: '29000' }}
      plan={{ annual_rate: '0.15', tax_factor: '1' }}
      latestFactMonth={3}
      onSave={onSave}
    />,
  )
  return onSave
}

describe('PlanTable cells', () => {
  it('leaves months without an actual blank, with screen-reader text only', () => {
    renderMade()
    const apr = rowOf(4)
    for (const i of [6, 8, 9]) expect(apr.cells[i].textContent).toBe('no value') // vs plan, interest vs plan, Annual yield
    expect(apr.cells[7].querySelector('.sr-only')).toBeTruthy()
    expect(apr.textContent).not.toContain('—')
    expect(within(apr).getByRole('button', { name: 'Apr actual, empty' }).textContent).toBe('no value+ add')
    // A month with a fact but no yield (no previous month) is blank in the Yield cell only.
    cleanup()
    render(<PlanTable rows={[row(1, { portfolio_fact: '110000', portfolio_fact_source: 'manual', portfolio_diff: '10000' }), ...made.slice(1)]} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} onSave={vi.fn()} />)
    expect(rowOf(1).cells[9].textContent).toBe('no value')
    expect(rowOf(1).cells[6].textContent).toMatch(/^\+10,000/)
  })

  it('shows the interest received and its difference from the plan in two separate cells, the difference coloured', () => {
    renderMade()
    expect(rowOf(2).cells[7].textContent).toBe('9,000')
    expect(rowOf(2).cells[8].textContent).toBe('-1,000')
    expect(rowOf(2).cells[8].querySelector('.text-negative')).toBeTruthy()
    expect(rowOf(1).cells[8].querySelector('.text-positive')).toBeTruthy()
    expect(rowOf(1).cells[8].textContent).toBe('+2,000')
    expect(rowOf(4).cells[8].textContent).toBe('no value') // no interest yet: no difference
    // Both are real cells with no min-width slots.
    expect(document.querySelector('[data-slot]')).toBeNull()
  })

  it('shows a "+ add" placeholder in empty editable cells only, visible on row hover and on keyboard focus', () => {
    renderMade()
    const placeholder = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-add-placeholder]')
    for (const name of ['Apr actual, empty']) {
      const button = within(rowOf(4)).getByRole('button', { name })
      const hint = placeholder(button)!
      expect(hint.textContent).toBe('+ add')
      expect(hint.getAttribute('aria-hidden')).toBe('true')
      expect(hint.className).toMatch(/opacity-0/)
      expect(hint.className).toMatch(/group-hover\/row:opacity-100/)
      expect(hint.className).toMatch(/group-focus-visible\/add:opacity-100/)
      expect(button.className).toMatch(/group\/add/)
    }
    expect(rowOf(4).className).toMatch(/group\/row/)
    // The default contribution is filled, so is the manual actual.
    expect(placeholder(within(rowOf(4)).getByRole('button', { name: /^Apr contribution, / }))).toBeNull()
    expect(placeholder(within(rowOf(1)).getByRole('button', { name: /^Jan actual, / }))).toBeNull()
    expect(document.querySelectorAll('[data-add-placeholder]').length).toBe(9) // Apr-Dec, actual
  })

  it('shows Plan start per month, and leaves it empty in the Total row', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(i + 1, { plan_start: String(i * 100000) }))
    render(<PlanTable rows={rows} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} onSave={vi.fn()} />)
    expect(rowOf(1).cells[1].textContent).toBe('0')
    expect(rowOf(2).cells[1].textContent).toBe('100,000')
    expect(rowOf(12).cells[1].textContent).toBe('1,100,000')
    expect(screen.getByText('Total').closest('tr')!.cells[1].textContent).toBe('no value')
  })

  it('right-aligns the interest received and its difference as real cells, in rows and in Total', () => {
    renderMade()
    const total = screen.getByText('Total').closest('tr') as HTMLTableRowElement
    for (const tr of [rowOf(1), rowOf(2), rowOf(4), total]) {
      expect(tr.cells).toHaveLength(10)
      for (const i of [7, 8]) expect(tr.cells[i].className).toMatch(/text-right/)
    }
  })

  it('draws the difference bar towards the sign, scaled to the largest difference of the year', () => {
    renderMade()
    const bar = (month: number) => rowOf(month).cells[6].querySelector<HTMLElement>('[data-diff-bar]')
    expect(bar(1)!.dataset.diffBar).toBe('positive')
    expect(bar(1)!.dataset.barWidth).toBe('33.3') // 10,000 of 30,000
    expect(bar(1)!.className).toMatch(/left-0/)
    expect(bar(1)!.className).toMatch(/bg-positive/)
    expect(bar(2)!.dataset.diffBar).toBe('negative')
    expect(bar(2)!.dataset.barWidth).toBe('33.3')
    expect(bar(2)!.className).toMatch(/right-0/)
    expect(bar(2)!.className).toMatch(/bg-negative/)
    expect(bar(3)!.dataset.barWidth).toBe('100.0') // the largest fills its half
    expect(bar(3)!.style.width).toBe('100%')
    expect(bar(4)).toBeNull() // no actual, no bar
    expect(bar(1)!.closest('[aria-hidden="true"]')).toBeTruthy() // decorative
    // The bar sits inside the Difference cell next to the number.
    expect(rowOf(1).cells[6].textContent).toMatch(/^\+10,000/)
  })

  it('colours the yield against the plan rate (annual rate x tax factor) and names it in a tooltip', () => {
    renderMade()
    const y = (month: number) => within(rowOf(month).cells[9]).getByText(/%$/)
    expect(y(1).textContent).toBe('15.0%')
    expect(y(1).className).toMatch(/text-positive/) // at the rate
    expect(y(2).className).toMatch(/text-positive/) // above
    expect(y(3).className).toMatch(/text-negative/) // below
    expect(y(3).title).toBe('Plan rate 15.0%')
    cleanup()
    // With a tax factor the plan rate is lower: 20% x 0.75 = 15%.
    render(<PlanTable rows={made} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} plan={{ annual_rate: '0.2', tax_factor: '0.75' }} onSave={vi.fn()} />)
    expect(within(rowOf(1).cells[9]).getByText('15.0%').className).toMatch(/text-positive/)
    expect(within(rowOf(1).cells[9]).getByText('15.0%').title).toBe('Plan rate 15.0%')
  })

  it('fills the Total row: plan end of December, the latest value and difference, interest with its summed difference', () => {
    renderMade()
    const total = screen.getByText('Total').closest('tr') as HTMLTableRowElement
    expect(total.cells[2].textContent).toBe('600,000') // Contribution
    expect(total.cells[3].textContent).toBe('120,000') // Plan interest
    expect(total.cells[4].textContent).toBe('1,200,000') // Plan end = December
    expect(total.cells[5].textContent).toBe('330,000') // Fact at the latest fact month (Mar)
    expect(total.cells[6].textContent).toBe('+30,000(+10.0%)') // that month's difference
    expect(total.cells[7].textContent).toBe('29,000') // total interest received
    expect(total.cells[8].textContent).toBe('-1,000') // summed interest differences (+2,000 -1,000 -2,000)
    expect(total.cells[9].textContent).toBe('no value') // Annual yield stays blank
    expect(total.querySelector('[data-diff-bar]')).toBeNull()
  })

  it('leaves the Total value and difference blank when no month has a fact', () => {
    render(<PlanTable rows={Array.from({ length: 12 }, (_, i) => row(i + 1))} totals={{ contributions: '1', planInterest: '2', interestFact: '0' }} latestFactMonth={null} onSave={vi.fn()} />)
    const total = screen.getByText('Total').closest('tr') as HTMLTableRowElement
    expect(total.cells[5].textContent).toBe('no value')
    expect(total.cells[6].textContent).toBe('no value')
    expect(total.cells[7].textContent).toBe('no value') // no interest fact anywhere: blank, not 0
    expect(total.cells[8].textContent).toBe('no value')
  })

  it('gives every cell box the same fixed height, filled or blank, so rows never differ in height', async () => {
    renderTable(await mockApi.planVsActual(2026))
    const boxes = [...document.querySelectorAll<HTMLElement>('tbody td button, tbody td .inline-block, tfoot td .inline-block')].filter((el) => !el.classList.contains('sr-only'))
    expect(boxes.length).toBeGreaterThan(50)
    for (const el of boxes) {
      expect(el.className, el.outerHTML).toMatch(/\bh-6\b/)
      expect(el.className, el.outerHTML).toMatch(/\balign-middle\b/)
    }
    // An empty editable cell (Dec actual) and a filled one (Mar actual) share the same box classes.
    const box = (el: HTMLElement) => el.className.split(' ').filter((c) => /^(h-6|py-0\.5|leading-5|align-middle)$/.test(c)).sort().join(' ')
    expect(box(within(rowOf(12)).getByRole('button', { name: /^Dec actual, empty/ }))).toBe(box(within(rowOf(3)).getByRole('button', { name: /^Mar actual,/ })))
  })

  it('reserves the bar width in the Total row so its difference lines up with the rows above', () => {
    renderMade()
    const total = screen.getByText('Total').closest('tr') as HTMLTableRowElement
    const spacer = total.cells[6].querySelector('.invisible') as HTMLElement
    expect(spacer.getAttribute('aria-hidden')).toBe('true')
    expect(spacer.className).toBe(rowOf(1).cells[6].querySelector('[aria-hidden]')!.className.replace(/ ?(relative|inline-flex|overflow-hidden|rounded-full|bg-muted)\b/g, '') + ' invisible')
  })

  it('draws no bar and does not crash when every difference is zero', () => {
    const flat = made.map((r) => (r.portfolio_diff === null ? r : { ...r, portfolio_diff: '0.0000' }))
    render(<PlanTable rows={flat} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} latestFactMonth={3} onSave={vi.fn()} />)
    expect(document.querySelectorAll('[data-diff-bar]')).toHaveLength(0)
    expect(rowOf(1).cells[6].textContent).toMatch(/^0/)
    expect(rowOf(1).cells[6].querySelector('[aria-hidden]')).toBeTruthy() // the empty track stays so the rows line up
  })

  it('scales the bars to the largest difference even when that one is negative', () => {
    const rows = made.map((r) => (r.month === 1 ? { ...r, portfolio_diff: '10000' } : r.month === 3 ? { ...r, portfolio_diff: '-40000' } : r))
    render(<PlanTable rows={rows} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} onSave={vi.fn()} />)
    const bar = (m: number) => rowOf(m).cells[6].querySelector<HTMLElement>('[data-diff-bar]')!
    expect(bar(3).dataset.diffBar).toBe('negative')
    expect(bar(3).dataset.barWidth).toBe('100.0')
    expect(bar(2).dataset.barWidth).toBe('25.0') // -10,000 of 40,000
    expect(bar(1).dataset.diffBar).toBe('positive')
    expect(bar(1).dataset.barWidth).toBe('25.0')
  })

  it('handles a plan rate of zero: a zero yield is at the rate, a negative one below', () => {
    const rows = made.map((r) => (r.month === 1 ? { ...r, annualized_yield: '0.000000' } : r.month === 2 ? { ...r, annualized_yield: '-0.050000' } : r))
    render(<PlanTable rows={rows} totals={{ contributions: '0', planInterest: '0', interestFact: '0' }} plan={{ annual_rate: '0', tax_factor: '1' }} onSave={vi.fn()} />)
    const y = (m: number) => within(rowOf(m).cells[9]).getByText(/%$/)
    expect(y(1).textContent).toBe('0.0%')
    expect(y(1).className).toMatch(/text-positive/)
    expect(y(1).title).toBe('Plan rate 0.0%')
    expect(y(2).textContent).toBe('-5.0%')
    expect(y(2).className).toMatch(/text-negative/)
    expect(y(3).className).toMatch(/text-positive/) // 10% is above 0%
  })

  it('shows a negative interest fact and a negative yield as they are', () => {
    const rows = made.map((r) => (r.month === 2 ? { ...r, interest_fact: '-3000', interest_diff: '-13000', annualized_yield: '-0.050000' } : r))
    render(<PlanTable rows={rows} totals={{ contributions: '0', planInterest: '0', interestFact: '17000' }} plan={{ annual_rate: '0.15', tax_factor: '1' }} latestFactMonth={3} onSave={vi.fn()} />)
    expect(rowOf(2).cells[7].textContent).toBe('-3,000')
    expect(rowOf(2).cells[8].textContent).toBe('-13,000')
    expect(within(rowOf(2).cells[9]).getByText('-5.0%').className).toMatch(/text-negative/)
  })
})

describe('PlanTable formulas', () => {
  const edit = (name: string, text: string) => {
    const input = screen.getByLabelText(name) as HTMLInputElement
    typeOver(input, text)
    return input
  }

  it('evaluates a formula and saves the result, without grouping it while typing', async () => {
    const onSave = renderMade()
    fireEvent.click(within(rowOf(3)).getByRole('button', { name: /^Mar actual/ }))
    const input = edit('Mar actual', '=500+25')
    expect(input.value).toBe('=500+25')
    press(input, 'Enter')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(3, { portfolio_fact: '525' }))
  })

  it('evaluates on blur too', async () => {
    const onSave = renderMade()
    fireEvent.click(within(rowOf(4)).getByRole('button', { name: 'Apr actual, empty' }))
    fireEvent.blur(edit('Apr actual', '=(1000+500)*2'))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(4, { portfolio_fact: '3000' }))
  })

  it('shows a formula error with the new hint and keeps the field open', async () => {
    const onSave = renderMade()
    fireEvent.click(within(rowOf(3)).getByRole('button', { name: /^Mar actual/ }))
    press(edit('Mar actual', '=5/0'), 'Enter')
    expect(await screen.findByText("Can't calculate this: division by zero")).toBeTruthy()
    press(edit('Mar actual', 'abc'), 'Enter')
    expect(await screen.findByText('Use digits, or a formula like =500+25.')).toBeTruthy()
    expect(onSave).not.toHaveBeenCalled()
  })
})

describe('PlanTable undo', () => {
  const open = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }))
  const enter = (label: string, text: string) => {
    const input = screen.getByLabelText(label) as HTMLInputElement
    insertOver(input, text)
    press(input, 'Enter')
  }
  /** What the month had before any edit (March in the made-up year: a manual actual, no override). */
  const MARCH = { contribution: null, portfolio_fact: '330000' }

  it('says what changed and puts the previous inputs of the month back after an overwrite', async () => {
    const onSave = renderMade()
    open(/^Mar actual/)
    enter('Mar actual', '340000')
    const status = await screen.findByRole('status')
    await waitFor(() => expect(status.textContent).toBe('Mar actual: 330,000 → 340,000 · Undo'))
    fireEvent.click(within(status).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
    expect(onSave).toHaveBeenLastCalledWith(3, MARCH) // the full set: the API replaces the month
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(''))
  })

  it('puts the value back after a clear', async () => {
    const onSave = renderMade()
    open(/^Mar actual/)
    enter('Mar actual', '')
    const status = await screen.findByRole('status')
    await waitFor(() => expect(status.textContent).toBe('Mar actual: 330,000 cleared · Undo'))
    fireEvent.click(within(status).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(3, MARCH))
  })

  it('undoes an overwritten contribution override back to the default (null)', async () => {
    const onSave = renderMade()
    open(/^Apr contribution/)
    enter('Apr contribution', '70000')
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Apr contribution: 50,000 → 70,000/))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(4, { contribution: null, portfolio_fact: null }))
  })

  it('keeps only the latest change, which goes away on the next edit', async () => {
    renderMade()
    open(/^Mar actual/)
    enter('Mar actual', '1000')
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Mar actual/))
    open(/^Feb actual/)
    enter('Feb actual', '2000')
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Feb actual: 190,000 → 2,000/))
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1)
  })

  it('shows no undo when the save fails or nothing changed', async () => {
    renderMade(vi.fn().mockRejectedValue(new Error('no')))
    open(/^Mar actual/)
    enter('Mar actual', '5')
    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('undoes to the inputs the save itself read (so an earlier save in flight is not reverted)', async () => {
    const before = { contribution: null, portfolio_fact: '999000' }
    const onSave = renderMade(vi.fn().mockResolvedValue({ previous: before }))
    open(/^Mar actual/)
    enter('Mar actual', '500')
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Undo$/))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(3, before))
  })
})
