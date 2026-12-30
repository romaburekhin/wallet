import type { ComponentProps } from 'react'
import { insertOver } from '@/test/typing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { components } from '@/api/schema'
import { BalancesGrid } from './BalancesGrid'
import { nextCell } from './gridNav'

type Item = components['schemas']['SnapshotItemRead']

afterEach(cleanup)

function item(id: number, name: string, asset_class: Item['asset_class'], extra: Partial<Item> = {}): Item {
  return {
    id,
    position_id: id,
    position_name: name,
    asset_class,
    qty: null,
    price: null,
    ccy: 'RUB',
    fx_rate: '1.00000000',
    value_ccy: '1000.0000',
    value_base: '1000.0000',
    return_pct: 100,
    in_invest_portfolio: false,
    price_origin: null,
    price_date: null,
    ...extra,
  }
}

// Display order is by asset class: bank_cash, deposit, share.
const ITEMS: Item[] = [
  item(3, 'Shares', 'share', { qty: '10.00000000', price: '5.0000', value_ccy: '50.0000', value_base: '50.0000' }),
  item(1, 'Debit card', 'bank_cash'),
  item(2, 'Savings', 'deposit'),
]

function renderGrid(overrides: Partial<ComponentProps<typeof BalancesGrid>> = {}) {
  const props = {
    items: ITEMS,
    previous: new Map<number, Item>(),
    isPriced: (i: Item) => i.asset_class === 'share',
    notes: {},
    rowErrors: {},
    issues: new Map(),
    texts: {},
    dirty: new Set<string>(),
    errors: {},
    classTotals: new Map<string, string>(),
    onText: vi.fn(),
    onPasteReject: vi.fn(),
    onCommit: vi.fn(),
    onRemove: vi.fn(),
    ...overrides,
  }
  render(<BalancesGrid {...props} />)
  return props
}

const cell = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const focused = () => document.activeElement?.getAttribute('aria-label')

describe('nextCell', () => {
  const rows = [[2], [2], [0, 1], []]

  it('Enter and arrows move vertically and pick the nearest editable column', () => {
    expect(nextCell(rows, { row: 0, col: 2 }, 'Enter')).toEqual({ row: 1, col: 2 })
    expect(nextCell(rows, { row: 1, col: 2 }, 'ArrowDown')).toEqual({ row: 2, col: 1 })
    expect(nextCell(rows, { row: 2, col: 0 }, 'ArrowUp')).toEqual({ row: 1, col: 2 })
    expect(nextCell(rows, { row: 2, col: 1 }, 'Enter', true)).toEqual({ row: 1, col: 2 })
  })

  it('stops at the edges and skips read-only rows', () => {
    expect(nextCell(rows, { row: 0, col: 2 }, 'ArrowUp')).toBeNull()
    expect(nextCell(rows, { row: 2, col: 1 }, 'Enter')).toBeNull() // the last row is read-only
  })

  it('Tab walks the row, then the next row; Shift+Tab walks back', () => {
    expect(nextCell(rows, { row: 2, col: 0 }, 'Tab')).toEqual({ row: 2, col: 1 })
    expect(nextCell(rows, { row: 1, col: 2 }, 'Tab')).toEqual({ row: 2, col: 0 })
    expect(nextCell(rows, { row: 2, col: 0 }, 'Tab', true)).toEqual({ row: 1, col: 2 })
    expect(nextCell(rows, { row: 2, col: 1 }, 'Tab')).toBeNull()
    expect(nextCell(rows, { row: 0, col: 2 }, 'Tab', true)).toBeNull()
  })

  it('left and right stay inside the row', () => {
    expect(nextCell(rows, { row: 2, col: 0 }, 'ArrowRight')).toEqual({ row: 2, col: 1 })
    expect(nextCell(rows, { row: 2, col: 1 }, 'ArrowRight')).toBeNull()
    expect(nextCell(rows, { row: 2, col: 0 }, 'ArrowLeft')).toBeNull()
  })
})

describe('BalancesGrid keyboard navigation', () => {
  it('Enter moves down the column across groups, landing on price for a securities row', () => {
    renderGrid()
    cell('Debit card: balance').focus()
    fireEvent.keyDown(cell('Debit card: balance'), { key: 'Enter' })
    expect(focused()).toBe('Savings: balance')
    fireEvent.keyDown(cell('Savings: balance'), { key: 'Enter' })
    expect(focused()).toBe('Shares: price')
    fireEvent.keyDown(cell('Shares: price'), { key: 'ArrowUp' })
    expect(focused()).toBe('Savings: balance')
  })

  it('Tab inside a securities row goes quantity then price, and Shift+Enter goes up', () => {
    renderGrid()
    cell('Shares: quantity').focus()
    fireEvent.keyDown(cell('Shares: quantity'), { key: 'Tab' })
    expect(focused()).toBe('Shares: price')
    fireEvent.keyDown(cell('Shares: price'), { key: 'Enter', shiftKey: true })
    expect(focused()).toBe('Savings: balance')
  })

  it('leaves Tab alone at the end of the table so the browser can move on', () => {
    renderGrid()
    cell('Shares: price').focus()
    expect(fireEvent.keyDown(cell('Shares: price'), { key: 'Tab' })).toBe(true) // not prevented
  })

  it('arrow left and right move between cells only at the text edges', () => {
    renderGrid()
    const qty = cell('Shares: quantity')
    qty.focus()
    qty.setSelectionRange(1, 1) // caret in the middle of "10"
    fireEvent.keyDown(qty, { key: 'ArrowRight' })
    expect(focused()).toBe('Shares: quantity')
    qty.setSelectionRange(2, 2)
    fireEvent.keyDown(qty, { key: 'ArrowRight' })
    expect(focused()).toBe('Shares: price')
  })

  it('commits the edited cell when focus leaves it', () => {
    const props = renderGrid()
    cell('Debit card: balance').focus()
    fireEvent.change(cell('Debit card: balance'), { target: { value: '1 234,5' } })
    expect(props.onText).toHaveBeenCalledWith('1:value', '1 234,5')
    fireEvent.keyDown(cell('Debit card: balance'), { key: 'Enter' })
    expect(props.onCommit).toHaveBeenCalledWith(1, 'value')
  })

  it('shows the typed text and the inline error of a cell that failed to parse', () => {
    renderGrid({ texts: { '1:value': '1,234' }, dirty: new Set(['1:value']), errors: { '1:value': 'ambiguous' } })
    expect(cell('Debit card: balance').value).toBe('1,234')
    expect(cell('Debit card: balance').getAttribute('aria-invalid')).toBe('true')
  })

  it('marks rows with a real issue with the red triangle and exposes the message', () => {
    renderGrid({ issues: new Map([[1, [{ code: 'negative_balance' as const, position_id: 1, message: 'Debit card has a negative balance (-₽1,235).' }]]]) })
    expect(screen.getAllByText('Debit card has a negative balance (-₽1,235).').length).toBeGreaterThan(0)
    expect(screen.getAllByTestId('row-issue')).toHaveLength(1)
    expect(screen.queryByTestId('row-large-change')).toBeNull()
    expect(screen.getByRole('row', { name: /Debit card/ }).className).toContain('bg-negative/10')
  })

  it('shows a large change as a neutral highlight with the message reachable, not as an issue', () => {
    renderGrid({ issues: new Map([[1, [{ code: 'large_change' as const, position_id: 1, message: 'Debit card changed by +₽50,000 since the previous snapshot (₽0 to ₽50,000).' }]]]) })
    expect(screen.queryByTestId('row-issue')).toBeNull()
    expect(screen.getByTestId('row-large-change').textContent).toContain('Large change')
    expect(screen.getByTestId('row-large-change').textContent).toContain('changed by +₽50,000')
    const row = screen.getByTestId('row-large-change').closest('tr')!
    expect(row.className).toContain('bg-highlight')
    expect(row.className).not.toContain('bg-negative')
  })

  it('keeps every amount of a tooltip message on one line: the sign, the symbol and the digits never break apart', () => {
    const message = 'Debit card changed by +₽50,000 since the previous snapshot (₽0 to ₽50,000).'
    renderGrid({ issues: new Map([[1, [{ code: 'large_change' as const, position_id: 1, message }]]]) })
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe(message)
    const amounts = [...tip.querySelectorAll('[data-amount]')]
    expect(amounts.map((a) => a.textContent)).toEqual(['+₽50,000', '₽0', '₽50,000'])
    for (const a of amounts) expect(a.className).toContain('whitespace-nowrap')
  })

  it('keeps the red triangle and adds the highlight when a row has both', () => {
    renderGrid({
      issues: new Map([
        [
          1,
          [
            { code: 'large_change' as const, position_id: 1, message: 'Debit card changed by +₽50,000 since the previous snapshot (₽0 to ₽50,000).' },
            { code: 'negative_balance' as const, position_id: 1, message: 'Debit card has a negative balance (-₽1,235).' },
          ],
        ],
      ]),
    })
    expect(screen.getAllByTestId('row-issue')).toHaveLength(1)
    expect(screen.getByTestId('row-large-change')).toBeTruthy()
    expect(screen.getByTestId('row-issue').closest('tr')!.className).toContain('bg-negative/10')
    expect(screen.getByTestId('row-issue').parentElement!.className).toContain('bg-highlight')
  })

  it('arrow right past the last cell reaches the remove button, and arrow left comes back', () => {
    renderGrid()
    const price = cell('Shares: price')
    price.focus()
    price.setSelectionRange(price.value.length, price.value.length)
    fireEvent.keyDown(price, { key: 'ArrowRight' })
    const remove = document.activeElement as HTMLButtonElement
    expect(remove.getAttribute('aria-label')).toBe('Remove Shares from this snapshot')
    fireEvent.keyDown(remove, { key: 'ArrowLeft' })
    expect(focused()).toBe('Shares: price')
  })

  it('shows hints and server rejections on the row', () => {
    renderGrid({
      notes: { '1:value': 'Liabilities are stored as negative: saved as -$5.00' },
      rowErrors: { 2: 'Savings: the server said no' },
    })
    expect(screen.getByText(/saved as -\$5\.00/)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Savings: the server said no')
  })

  it('has Last week followed by Change', () => {
    renderGrid()
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(expect.arrayContaining(['Name', 'Ticker', 'Currency', 'Bank', 'Last week', 'Change']))
    expect(headers.indexOf('Change')).toBe(headers.indexOf('Last week') + 1)
  })

  it('keeps the column header row sticky inside its own scroll box', () => {
    renderGrid()
    const heads = screen.getAllByRole('columnheader').filter((h) => h.getAttribute('scope') === 'col')
    expect(heads.length).toBeGreaterThan(5)
    for (const h of heads) expect(h.className).toMatch(/\bsticky\b/)
    expect(screen.getByTestId('balances-scroll').className).toMatch(/overflow-auto/)
  })

  it('shows server values grouped with spaces, and an untouched cell reports no text and is not dirty', () => {
    const props = renderGrid({ items: [item(1, 'Debit card', 'bank_cash', { value_ccy: '10000000.0000' }), ...ITEMS.slice(0, 1)] })
    const input = cell('Debit card: balance')
    expect(input.value).toBe('10 000 000')
    input.focus()
    fireEvent.blur(input)
    expect(props.onText).not.toHaveBeenCalled() // formatting an untouched value never creates typed text
    expect(input.className).not.toMatch(/border-primary/)
  })

  it('groups typed digits with spaces and reports the grouped text; commas and dots stay as typed', () => {
    const props = renderGrid()
    const input = cell('Debit card: balance')
    input.focus()
    insertOver(input, '10000000')
    expect(props.onText).toHaveBeenLastCalledWith('1:value', '10 000 000')
    insertOver(input, '1,234.567')
    expect(props.onText).toHaveBeenLastCalledWith('1:value', '1,234.567')
  })

  it('does not group a formula while it is typed', () => {
    const props = renderGrid()
    const input = cell('Debit card: balance')
    input.focus()
    insertOver(input, '=10000+25000')
    expect(props.onText).toHaveBeenLastCalledWith('1:value', '=10000+25000')
  })

  it('rejects pasted text with line breaks or tabs and lets a plain number through', () => {
    const props = renderGrid()
    const input = cell('Debit card: balance')
    const paste = (text: string) => {
      const e = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { getData: () => string } }
      e.clipboardData = { getData: () => text }
      input.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(paste('12\n34')).toBe(true)
    expect(paste('12\t34')).toBe(true)
    expect(props.onPasteReject).toHaveBeenCalledWith('1:value', expect.stringMatching(/line breaks or tabs/))
    expect(props.onPasteReject).toHaveBeenCalledTimes(2)
    expect(paste('1 234,5')).toBe(false)
  })
})

