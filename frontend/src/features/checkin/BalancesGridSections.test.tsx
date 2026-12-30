import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { components } from '@/api/schema'
import { BalancesGrid, type BalancesGridProps } from './BalancesGrid'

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

const priced = (n: string): Partial<Item> => ({ qty: '1.00000000', price: '5.0000', value_ccy: '5.0000', value_base: '5.0000', position_name: n })
const ITEMS: Item[] = [
  item(1, 'Debit card', 'bank_cash'),
  item(2, 'Savings', 'deposit'),
  item(3, 'Wallet', 'cash'),
  item(4, 'Loan', 'receivable'),
  item(5, 'Mortgage', 'liability', { value_ccy: '-5000.0000', value_base: '-5000.0000' }),
  item(6, 'Shares', 'share', priced('Shares')),
  item(7, 'Bonds', 'bond', priced('Bonds')),
  item(8, 'Funds', 'fund', priced('Funds')),
  item(9, 'Coins', 'crypto', priced('Coins')),
]
const PRICED = ['share', 'bond', 'fund', 'crypto']

function renderGrid(overrides: Partial<BalancesGridProps> = {}) {
  render(
    <BalancesGrid
      items={ITEMS}
      previous={new Map()}
      isPriced={(i) => PRICED.includes(i.asset_class)}
      notes={{}}
      rowErrors={{}}
      issues={new Map()}
      texts={{}}
      dirty={new Set()}
      errors={{}}
      classTotals={new Map()}
      onText={vi.fn()}
      onPasteReject={vi.fn()}
      onCommit={vi.fn()}
      onRemove={vi.fn()}
      {...overrides}
    />,
  )
}

const cell = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const focused = () => document.activeElement?.getAttribute('aria-label')
const headersOf = (section: string) =>
  within(screen.getByRole('region', { name: section }))
    .getAllByRole('columnheader')
    .map((h) => h.textContent)
    .filter((t) => t !== 'Remove' && t !== 'Edit')

describe('BalancesGrid sections per asset class', () => {
  it('gives each asset class its own header row with only the columns that make sense', () => {
    renderGrid()
    const money = ['Currency', 'Balance', 'Last week', 'Change', 'In RUB', 'Invest']
    const qtyPrice = ['Currency', 'Quantity', 'Price', 'Value', 'Change', 'In RUB', 'Invest']
    expect(headersOf('Bank accounts')).toEqual(['Name', 'Bank', ...money])
    expect(headersOf('Deposits')).toEqual(['Name', 'Matures', 'Bank', ...money])
    expect(headersOf('Cash')).toEqual(['Name', ...money])
    expect(headersOf('Receivables')).toEqual(['Name', 'Counterparty', 'Currency', 'Balance', 'Return %', 'Last week', 'Change', 'In RUB', 'Invest'])
    expect(headersOf('Liabilities')).toEqual(['Name', 'Counterparty', ...money])
    expect(headersOf('Shares')).toEqual(['Name', 'Ticker', 'Bank', ...qtyPrice])
    expect(headersOf('Bonds')).toEqual(['Name', 'Ticker', 'Matures', 'Bank', ...qtyPrice])
    expect(headersOf('Funds')).toEqual(['Name', 'Ticker', 'Bank', ...qtyPrice])
    expect(headersOf('Crypto')).toEqual(['Name', 'Bank', ...qtyPrice])
  })

  it('has no unused columns: cash has no bank, bank accounts no quantity', () => {
    renderGrid()
    expect(headersOf('Cash')).not.toContain('Bank')
    expect(headersOf('Bank accounts')).not.toContain('Quantity')
    expect(screen.queryByLabelText('Wallet: quantity')).toBeNull()
    expect(screen.getByLabelText('Shares: quantity')).toBeTruthy()
  })

  it('keeps the group header sticky and the totals free of truncation so nothing is cut off', () => {
    renderGrid({ classTotals: new Map([['bank_cash', '5300000.0000']]) })
    const total = screen.getByTestId('group-total-bank_cash')
    expect(total.textContent).toBe('₽5,300,000')
    expect(total.className).toMatch(/whitespace-nowrap/)
    expect(total.className).not.toMatch(/truncate|overflow-hidden|text-ellipsis/)
    expect(total.parentElement!.className).toMatch(/sticky top-0/)
    for (const table of screen.getAllByRole('table')) {
      expect(table.className).toMatch(/table-fixed/)
      expect(table.className).not.toMatch(/min-w-/)
    }
    for (const td of screen.getAllByRole('cell')) expect(td.className).not.toMatch(/truncate|text-ellipsis/) // only the ticker and counterparty cells clip, as a safety net
  })

  it('moves from cell to cell across sections in reading order', () => {
    renderGrid()
    cell('Debit card: balance').focus()
    fireEvent.keyDown(cell('Debit card: balance'), { key: 'ArrowDown' })
    expect(focused()).toBe('Wallet: balance')
    fireEvent.keyDown(cell('Wallet: balance'), { key: 'Tab' })
    expect(focused()).toBe('Savings: balance')
    cell('Savings: balance').focus()
    fireEvent.keyDown(cell('Savings: balance'), { key: 'Tab' })
    expect(focused()).toBe('Loan: balance')
    cell('Mortgage: balance').focus()
    fireEvent.keyDown(cell('Mortgage: balance'), { key: 'Tab' })
    expect(focused()).toBe('Shares: quantity')
    fireEvent.keyDown(cell('Shares: quantity'), { key: 'Tab', shiftKey: true })
    expect(focused()).toBe('Mortgage: balance')
  })
})
