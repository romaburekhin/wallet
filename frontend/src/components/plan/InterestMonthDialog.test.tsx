import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { PlanPage } from '@/pages/PlanPage'
import { typeOver } from '@/test/typing'
import { InterestMonthDialog } from './InterestMonthDialog'

// All numbers come from the made-up mock plan and its mock interest entries: November 2026 has Coupons 2,000 RUB (Nov 3)
// and a CNY deposit payout of 100 CNY at 11.5 (Nov 5), 3,150 in total; March has one imported entry with a formula note.
afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })

async function renderPage() {
  render(
    <QueryClientProvider client={client()}>
      <MemoryRouter>
        <PlanPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByText('Portfolio dynamics')
}

const rowOf = (month: number) => document.querySelector<HTMLElement>(`tr[data-month="${month}"]`)!
const interestCell = (month: number, label: string) => within(rowOf(month)).getByRole('button', { name: new RegExp(`^${label} interest received, .*open entries$`) })
const dialog = () => screen.getByRole('dialog')
const openMonth = async (month: number, label: string) => {
  fireEvent.click(interestCell(month, label))
  return within(await screen.findByRole('dialog'))
}
const openForm = async (d: ReturnType<typeof within>) => {
  fireEvent.click(await d.findByRole('button', { name: 'Add entry' }))
  return within(await d.findByRole('form', { name: 'Interest entry' }))
}

/** Picks an option of a select by its visible text. */
function choose(scope: ReturnType<typeof within>, label: string, optionText: string) {
  const select = scope.getByLabelText(label) as HTMLSelectElement
  const option = within(select).getByRole('option', { name: optionText }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: option.value } })
}

const setDate = (scope: ReturnType<typeof within>, iso: string) => fireEvent.change(scope.getByLabelText('Date'), { target: { value: iso } })
const rateField = (scope: ReturnType<typeof within>) => scope.getByLabelText(/^Bank rate/) as HTMLInputElement
const entryRow = (id: number) => dialog().querySelector<HTMLElement>(`tr[data-entry="${id}"]`)!

describe('InterestMonthDialog', () => {
  it('opens from the month name and from the interest cell', async () => {
    await renderPage()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(rowOf(11)).getByRole('button', { name: 'Nov, open interest entries' }))
    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'November 2026: interest received' })).toBeTruthy()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(interestCell(3, 'Mar'))
    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'March 2026: interest received' })).toBeTruthy()
  })

  it('names the interest cell by month, with its sum shown and a "+ add" hint when the month has no entries', async () => {
    await renderPage()
    expect(interestCell(11, 'Nov').textContent).toBe('3,150')
    const empty = interestCell(12, 'Dec')
    expect(empty.querySelector('[data-add-placeholder]')!.textContent).toBe('+ add')
  })

  it('lists the month\'s entries with amount, rate and RUB value, and the month total', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    const table = within(await d.findByRole('table'))
    const rows = table.getAllByRole('row').slice(1, -1) // without the header and the Total row
    expect(rows).toHaveLength(2)
    const cells = (row: HTMLElement) => [...row.querySelectorAll('td')].slice(0, 5).map((c) => c.textContent)
    expect(cells(rows[0])).toEqual(['Nov 3', 'Coupons', '₽2,000.00', '', '₽2,000.00'])
    expect(cells(rows[1])).toEqual(['Nov 5', 'CNY deposit', '¥100.00', '11.5', '₽1,150.00'])
    expect(within(table.getByText('Total').closest('tr')!).getByText('₽3,150.00')).toBeTruthy()
  })

  it('shows an imported entry\'s note on hover', async () => {
    await renderPage()
    const d = await openMonth(3, 'Mar')
    await d.findByRole('table')
    expect(d.getByText('Imported').title).toBe('=9000+876.5')
  })

  it('adds an entry: category default currency, prefilled suggested rate, live RUB value', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    const form = await openForm(d)
    choose(form, 'Category', 'CNY deposit')
    expect((form.getByLabelText('Currency') as HTMLSelectElement).value).toBe('CNY')
    setDate(form, '2026-11-20')
    await waitFor(() => expect(rateField(form).value).toBe('11.5')) // the latest CNY entry on or before the date
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '10')
    expect(form.getByRole('status').textContent).toBe('₽115.00')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    await waitFor(() => expect(d.queryByRole('form', { name: 'Interest entry' })).toBeNull())
    // The new payout is listed, the month total and the plan row moved with it.
    expect(await d.findByText('Nov 20')).toBeTruthy()
    await waitFor(() => expect(within(d.getByText('Total').closest('tr')!).getByText('₽3,265.00')).toBeTruthy())
    await waitFor(() => expect(interestCell(11, 'Nov').textContent).toBe('3,265'))
    const saved = (await mockApi.interestEntries(2026, 11)).find((e) => e.date === '2026-11-20')!
    expect(saved).toMatchObject({ category_name: 'CNY deposit', amount: '10.0000', ccy: 'CNY', rate: '11.50000000', value_base: '115.0000' })
  })

  it('rounds the live RUB value half up to 2 places', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    choose(form, 'Currency', 'USD')
    typeOver(rateField(form), '90.5')
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '0.0001') // 0.00905 -> 0.0091 -> 0.01
    expect(form.getByRole('status').textContent).toBe('₽0.01')
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '-2')
    expect(form.getByRole('status').textContent).toBe('-₽181.00')
  })

  it('keeps a hand-picked currency when the category changes', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    // Before any hand change the currency follows the category.
    choose(form, 'Category', 'CNY deposit')
    expect((form.getByLabelText('Currency') as HTMLSelectElement).value).toBe('CNY')
    choose(form, 'Category', 'Coupons')
    expect((form.getByLabelText('Currency') as HTMLSelectElement).value).toBe('RUB')
    // After picking it by hand, it stays.
    choose(form, 'Currency', 'USD')
    choose(form, 'Category', 'CNY deposit')
    expect((form.getByLabelText('Currency') as HTMLSelectElement).value).toBe('USD')
    choose(form, 'Category', 'Dividends')
    expect((form.getByLabelText('Currency') as HTMLSelectElement).value).toBe('USD')
  })

  it('adds a category from the dropdown and selects it', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    choose(form, 'Category', '+ New category…')
    const group = within(form.getByRole('group', { name: 'New category' }))
    typeOver(group.getByLabelText('Category name') as HTMLInputElement, '  Bonds ')
    choose(group, 'Default currency', 'USD')
    fireEvent.click(group.getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(form.queryByRole('group', { name: 'New category' })).toBeNull())
    const select = form.getByLabelText('Category') as HTMLSelectElement
    await waitFor(() => expect(select.selectedOptions[0].textContent).toBe('Bonds'))
    expect((form.getByLabelText('Currency') as HTMLSelectElement).value).toBe('USD') // the new category's default
    expect((await mockApi.incomeCategories()).find((c) => c.name === 'Bonds')).toMatchObject({ default_ccy: 'USD', entry_count: 0 })
  })

  it('shows a duplicate category name error under the name field', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    choose(form, 'Category', '+ New category…')
    const group = within(form.getByRole('group', { name: 'New category' }))
    const name = group.getByLabelText('Category name') as HTMLInputElement
    typeOver(name, ' coupons ')
    fireEvent.click(group.getByRole('button', { name: 'Add category' }))
    const alert = await group.findByRole('alert')
    expect(alert.textContent).toMatch(/already exists/)
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(name.getAttribute('aria-describedby')).toBe(alert.id) // sits under the field, tied to it
    expect(group.getByLabelText('Category name')).toBe(name) // the field stays open to fix the name
    expect((await mockApi.incomeCategories()).filter((c) => c.name.toLowerCase() === 'coupons')).toHaveLength(1)
  })

  it('blocks saving a foreign entry without a rate', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    choose(form, 'Category', 'Coupons')
    choose(form, 'Currency', 'RSD') // no stored rate and no earlier entry: nothing to suggest
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '100')
    expect(rateField(form).value).toBe('')
    expect(form.getByRole('status').textContent).toBe('—')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    expect(await form.findByText('Enter the bank rate for RSD.')).toBeTruthy()
    expect(await mockApi.interestEntries(2026, 11)).toHaveLength(2)
    // A rate that is not positive is refused too.
    typeOver(rateField(form), '0')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    expect(await form.findByText('The rate must be greater than 0.')).toBeTruthy()
    expect(await mockApi.interestEntries(2026, 11)).toHaveLength(2)
  })

  it('also asks for the category and the amount, and keeps the date inside the month', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    setDate(form, '2026-12-02')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    expect(await form.findByText('Choose a category.')).toBeTruthy()
    expect(form.getByText('Pick a date in November 2026.')).toBeTruthy()
    expect(form.getByText('Enter an amount.')).toBeTruthy()
    expect(await mockApi.interestEntries(2026, 11)).toHaveLength(2)
  })

  it('edits an entry and the plan row total updates', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    await d.findByRole('table')
    fireEvent.click(d.getByRole('button', { name: 'Edit Coupons entry of Nov 3' }))
    const form = within(await d.findByRole('form', { name: 'Interest entry' }))
    expect((form.getByLabelText('Amount') as HTMLInputElement).value).toBe('2000')
    expect((form.getByLabelText('Category') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Coupons')
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '2500')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    await waitFor(() => expect(within(entryRow(10)).getAllByText('₽2,500.00')).toHaveLength(2))
    await waitFor(() => expect(within(d.getByText('Total').closest('tr')!).getByText('₽3,650.00')).toBeTruthy())
    await waitFor(() => expect(interestCell(11, 'Nov').textContent).toBe('3,650'))
  })

  it('deletes an entry after an inline confirmation, and the last one empties the month', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    await d.findByRole('table')
    // Keep leaves it as it was.
    fireEvent.click(d.getByRole('button', { name: 'Delete Coupons entry of Nov 3' }))
    expect(d.getByText('Delete?')).toBeTruthy()
    fireEvent.click(d.getByRole('button', { name: 'Keep Coupons entry of Nov 3' }))
    expect(d.queryByText('Delete?')).toBeNull()
    expect(await mockApi.interestEntries(2026, 11)).toHaveLength(2)
    // Confirming removes it, and the plan row follows.
    fireEvent.click(d.getByRole('button', { name: 'Delete Coupons entry of Nov 3' }))
    fireEvent.click(d.getByRole('button', { name: 'Confirm delete of Coupons entry of Nov 3' }))
    await waitFor(() => expect(d.queryByText('Coupons')).toBeNull())
    await waitFor(() => expect(within(d.getByText('Total').closest('tr')!).getByText('₽1,150.00')).toBeTruthy())
    await waitFor(() => expect(interestCell(11, 'Nov').textContent).toBe('1,150'))
    // The last one leaves the month without entries: no sum at all.
    fireEvent.click(d.getByRole('button', { name: 'Delete CNY deposit entry of Nov 5' }))
    fireEvent.click(d.getByRole('button', { name: 'Confirm delete of CNY deposit entry of Nov 5' }))
    expect(await d.findByText('No entries in this month yet.')).toBeTruthy()
    await waitFor(() => expect(interestCell(11, 'Nov').textContent).toBe('+ add'))
    expect((await mockApi.planVsActual(2026)).months[10].interest_fact).toBeNull()
  })
})

const focused = () => document.activeElement

describe('InterestMonthDialog names', () => {
  it('puts the value in the interest cell name, and says what the month name does', async () => {
    await renderPage()
    expect(within(rowOf(11)).getByRole('button', { name: 'Nov interest received, ₽3,150, open entries' })).toBeTruthy()
    expect(within(rowOf(12)).getByRole('button', { name: 'Dec interest received, no entries, open entries' })).toBeTruthy()
    expect(within(rowOf(11)).getByRole('button', { name: 'Nov, open interest entries' })).toBeTruthy()
  })
})

describe('InterestMonthDialog focus', () => {
  it('moves focus to Confirm, back to the trash on Keep, and to Add entry after a delete', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    const trash = await d.findByRole('button', { name: 'Delete Coupons entry of Nov 3' })
    fireEvent.click(trash)
    expect(focused()).toBe(d.getByRole('button', { name: 'Confirm delete of Coupons entry of Nov 3' }))
    fireEvent.click(d.getByRole('button', { name: 'Keep Coupons entry of Nov 3' }))
    await waitFor(() => expect(focused()).toBe(d.getByRole('button', { name: 'Delete Coupons entry of Nov 3' })))
    fireEvent.click(d.getByRole('button', { name: 'Delete Coupons entry of Nov 3' }))
    fireEvent.click(d.getByRole('button', { name: 'Confirm delete of Coupons entry of Nov 3' }))
    await waitFor(() => expect(d.queryByText('Coupons')).toBeNull())
    await waitFor(() => expect(focused()).toBe(d.getByRole('button', { name: 'Add entry' })))
  })

  it('moves focus to Add entry when the form closes by Save or Cancel', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    let form = await openForm(d)
    fireEvent.click(form.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(focused()).toBe(d.getByRole('button', { name: 'Add entry' })))
    form = await openForm(d)
    choose(form, 'Category', 'Coupons')
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '5')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    await waitFor(() => expect(d.queryByRole('form', { name: 'Interest entry' })).toBeNull())
    await waitFor(() => expect(focused()).toBe(d.getByRole('button', { name: 'Add entry' })))
  })
})

describe('InterestMonthDialog review fixes', () => {
  it('closes the form when the entry it edits is deleted', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    fireEvent.click(await d.findByRole('button', { name: 'Edit Coupons entry of Nov 3' }))
    await d.findByRole('form', { name: 'Interest entry' })
    fireEvent.click(d.getByRole('button', { name: 'Delete Coupons entry of Nov 3' }))
    fireEvent.click(d.getByRole('button', { name: 'Confirm delete of Coupons entry of Nov 3' }))
    await waitFor(() => expect(d.queryByRole('form', { name: 'Interest entry' })).toBeNull())
    expect(await mockApi.interestEntries(2026, 11)).toHaveLength(1)
  })

  it('prefills a three-decimal rate so that it reads back unambiguously, and saves it', async () => {
    await mockApi.createInterestEntry({ date: '2026-11-10', category_id: 3, amount: '1', ccy: 'CNY', rate: '12.345', note: null })
    await renderPage()
    const d = await openMonth(11, 'Nov')
    const form = await openForm(d)
    choose(form, 'Category', 'CNY deposit')
    setDate(form, '2026-11-20')
    await waitFor(() => expect(rateField(form).value).toBe('12.3450')) // "12.345" would read as 12 345 or 12.345
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '10')
    expect(form.getByRole('status').textContent).toBe('₽123.45')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    await waitFor(() => expect(d.queryByRole('form', { name: 'Interest entry' })).toBeNull())
    const saved = (await mockApi.interestEntries(2026, 11)).find((e) => e.date === '2026-11-20')!
    expect(saved).toMatchObject({ rate: '12.34500000', value_base: '123.4500' })
  })

  it('saves an edited entry whose amount and rate have three decimals without asking to disambiguate', async () => {
    const created = await mockApi.createInterestEntry({ date: '2026-11-12', category_id: 3, amount: '1.234', ccy: 'CNY', rate: '12.345', note: null })
    await renderPage()
    const d = await openMonth(11, 'Nov')
    fireEvent.click(await d.findByRole('button', { name: 'Edit CNY deposit entry of Nov 12' }))
    const form = within(await d.findByRole('form', { name: 'Interest entry' }))
    expect((form.getByLabelText('Amount') as HTMLInputElement).value).toBe('1.2340')
    expect(rateField(form).value).toBe('12.3450')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    await waitFor(() => expect(d.queryByRole('form', { name: 'Interest entry' })).toBeNull())
    expect((await mockApi.interestEntries(2026, 11)).find((e) => e.id === created.id)).toMatchObject({ amount: '1.2340', rate: '12.34500000' })
  })

  it('shows up to 4 decimals of an amount, trimmed', async () => {
    await mockApi.createInterestEntry({ date: '2026-11-07', category_id: 3, amount: '10.1234', ccy: 'CNY', rate: '11.5', note: null })
    await renderPage()
    const d = await openMonth(11, 'Nov')
    expect(await d.findByText('¥10.1234')).toBeTruthy()
    expect(d.getByText('¥100.00')).toBeTruthy()
  })

  it('keeps showing the last suggested rate while the next one loads, and never asks while a rate is typed', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    choose(form, 'Category', 'CNY deposit')
    setDate(form, '2026-11-20')
    await waitFor(() => expect(rateField(form).value).toBe('11.5'))
    setDate(form, '2026-11-25')
    expect(rateField(form).value).toBe('11.5') // no empty flicker on a new date
  })

  it('keeps a hand-typed rate when the suggestion arrives and when the date changes later', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    choose(form, 'Category', 'CNY deposit') // the suggestion is requested...
    typeOver(rateField(form), '12.5') // ...but the rate is typed before it arrives
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(rateField(form).value).toBe('12.5')
    setDate(form, '2026-11-03')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(rateField(form).value).toBe('12.5')
    // Changing the currency by hand drops the typed rate for the old one.
    choose(form, 'Currency', 'USD')
    await waitFor(() => expect(rateField(form).value).toBe('90.5'))
  })

  it('does not submit the entry form on Enter in the category name, and keeps the group open after a 409', async () => {
    await renderPage()
    const form = await openForm(await openMonth(11, 'Nov'))
    choose(form, 'Category', 'Coupons')
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '5')
    choose(form, 'Category', '+ New category…')
    const group = within(form.getByRole('group', { name: 'New category' }))
    const name = group.getByLabelText('Category name') as HTMLInputElement
    typeOver(name, 'coupons')
    expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(false) // default prevented: no implicit form submit
    expect((await group.findByRole('alert')).textContent).toMatch(/already exists/)
    expect(form.getByRole('group', { name: 'New category' })).toBeTruthy()
    expect(await mockApi.interestEntries(2026, 11)).toHaveLength(2) // no entry created
    // A fresh name is added with Enter too, and the entry form is still not submitted.
    typeOver(name, 'Bonds')
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(form.queryByRole('group', { name: 'New category' })).toBeNull())
    expect(await mockApi.interestEntries(2026, 11)).toHaveLength(2)
  })

  it('keeps the note of an edited entry', async () => {
    await renderPage()
    const d = await openMonth(11, 'Nov')
    fireEvent.click(await d.findByRole('button', { name: 'Edit CNY deposit entry of Nov 5' }))
    const form = within(await d.findByRole('form', { name: 'Interest entry' }))
    expect((form.getByLabelText('Note (optional)') as HTMLInputElement).value).toBe('Deposit payout')
    typeOver(form.getByLabelText('Amount') as HTMLInputElement, '120')
    fireEvent.click(form.getByRole('button', { name: 'Save entry' }))
    await waitFor(() => expect(d.queryByRole('form', { name: 'Interest entry' })).toBeNull())
    const saved = (await mockApi.interestEntries(2026, 11)).find((e) => e.id === 11)!
    expect(saved).toMatchObject({ amount: '120.0000', rate: '11.50000000', note: 'Deposit payout' })
  })
})

describe('InterestMonthDialog date default', () => {
  async function formFor(today: string) {
    render(
      <QueryClientProvider client={client()}>
        <InterestMonthDialog year={2026} month={11} total={null} today={today} onClose={() => {}} />
      </QueryClientProvider>,
    )
    const form = await openForm(within(await screen.findByRole('dialog')))
    return form.getByLabelText('Date') as HTMLInputElement
  }

  it('is today inside the current month', async () => {
    expect((await formFor('2026-11-17')).value).toBe('2026-11-17')
  })

  it('is the last day of the month otherwise', async () => {
    expect((await formFor('2026-12-03')).value).toBe('2026-11-30')
  })

  it('starts with no category and no amount, in the base currency', async () => {
    await formFor('2026-11-17')
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('')
    expect((screen.getByLabelText('Currency') as HTMLSelectElement).value).toBe('RUB')
    expect(screen.queryByLabelText(/^Bank rate/)).toBeNull() // only a foreign currency has a rate
  })
})
