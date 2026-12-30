import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { components } from '@/api/schema'
import { decimalSum } from '@/lib/money'
import { ReviewStep } from './ReviewStep'

afterEach(cleanup)

type Detail = components['schemas']['SnapshotDetail']
type Item = components['schemas']['SnapshotItemRead']
type AssetClass = components['schemas']['AssetClass']

const item = (id: number, name: string, asset_class: AssetClass, value: string, invest = false): Item => ({
  id,
  position_id: id,
  position_name: name,
  asset_class,
  qty: null,
  price: null,
  ccy: 'RUB',
  fx_rate: '1.00000000',
  value_ccy: value,
  value_base: value,
  return_pct: 100,
  in_invest_portfolio: invest,
  price_origin: null,
  price_date: null,
})

function detail(id: number, date: string, items: Item[]): Detail {
  const classes = [...new Set(items.map((i) => i.asset_class))]
  const sum = (rows: Item[]) => decimalSum(rows.map((r) => r.value_base))
  return {
    id,
    date,
    status: 'final',
    source: 'app',
    note: null,
    totals: { assets_base: sum(items), liabilities_base: '0', net_worth_base: sum(items) },
    items,
    by_asset_class: classes.map((c) => ({ asset_class: c, value_base: sum(items.filter((i) => i.asset_class === c)) })),
    by_currency: [{ ccy: 'RUB', value_ccy: sum(items), value_base: sum(items) }],
    issues: [],
    previous_id: null,
    reopened: false,
  } as Detail
}

// Last week the fund and the bond were in the portfolio; this week the bond is out, the share is in and the cash never was.
const PREVIOUS = detail(1, '2026-11-07', [
  item(1, 'Debit card', 'bank_cash', '1000.0000'),
  item(2, 'Index fund', 'fund', '5000.0000', true),
  item(3, 'Gov bond', 'bond', '3000.0000', true),
  item(4, 'Large Bank', 'share', '2000.0000', false),
])
const DRAFT = detail(2, '2026-11-14', [
  item(1, 'Debit card', 'bank_cash', '1500.0000'),
  item(2, 'Index fund', 'fund', '5500.0000', true),
  item(3, 'Gov bond', 'bond', '3000.0000', false),
  item(4, 'Large Bank', 'share', '2500.0000', true),
])

function renderReview(draft = DRAFT, previous = PREVIOUS) {
  render(<ReviewStep draft={draft} previous={previous} history={undefined} blocker={null} finalizing={false} error={null} onBack={vi.fn()} onFinalize={vi.fn()} />)
}

const names = (table: HTMLElement) => within(table).getAllByRole('rowheader').map((h) => h.textContent)
// Position rows carry a "RUB" detail suffix: compare the first word.
const firstWords = (table: HTMLElement) => names(table).map((n) => n!.split(' ')[0].replace('RUB', ''))
const sortButton = (table: HTMLElement, label: string) => within(table).getByRole('button', { name: label })
const header = (table: HTMLElement, label: string) => within(table).getByRole('columnheader', { name: label })
const classTable = () => screen.getByRole('table', { name: 'Changes by asset class' })
const investTable = () => screen.getByRole('table', { name: 'Invest portfolio' })
const biggestTable = () => screen.getByRole('table', { name: 'Biggest changes vs last week' })

describe('ReviewStep: Invest portfolio card', () => {
  it('lists the flagged classes by change, biggest rise first, with a total last', () => {
    renderReview()
    expect(header(investTable(), 'Change').getAttribute('aria-sort')).toBe('descending')
    expect(names(investTable())).toEqual(['Shares', 'Funds', 'Bonds', 'Invest portfolio'])
  })

  it('uses last week flags for last week and this week flags for this week', () => {
    renderReview()
    const rowOf = (n: string) => within(within(investTable()).getByRole('rowheader', { name: n }).closest('tr')!).getAllByRole('cell').map((c) => c.textContent)
    expect(rowOf('Bonds')).toEqual(['₽3,000', '₽0', '-₽3,000', '-100.0%'])
    expect(rowOf('Shares')).toEqual(['₽0', '₽2,500', '+₽2,500', '—'])
    expect(rowOf('Invest portfolio')).toEqual(['₽8,000', '₽8,000', '₽0', '0.0%'])
  })

  it('is hidden when nothing is flagged in either week', () => {
    const none = (d: Detail) => ({ ...d, items: d.items.map((i) => ({ ...i, in_invest_portfolio: false })) })
    renderReview(none(DRAFT), none(PREVIOUS))
    expect(screen.queryByRole('table', { name: 'Invest portfolio' })).toBeNull()
  })

  it('is hidden when last week has no position-level rows (a per-class week)', () => {
    const legacy = { ...PREVIOUS, items: PREVIOUS.items.map((i) => ({ ...i, position_id: null, in_invest_portfolio: false })) } as Detail
    renderReview(DRAFT, legacy)
    expect(screen.queryByRole('table', { name: 'Invest portfolio' })).toBeNull()
  })

  it('sits right after Changes by asset class', () => {
    renderReview()
    const titles = screen.getAllByRole('table').map((t) => t.getAttribute('aria-label'))
    expect(titles.slice(0, 3)).toEqual(['Changes by asset class', 'Invest portfolio', 'Biggest changes vs last week'])
  })
})

describe('ReviewStep: sortable tables', () => {
  it('sorts the class table by a header, flips on a second click and keeps Net worth last', () => {
    renderReview()
    expect(header(classTable(), 'Class').getAttribute('aria-sort')).toBe('none')
    fireEvent.click(sortButton(classTable(), 'Class'))
    expect(header(classTable(), 'Class').getAttribute('aria-sort')).toBe('ascending')
    expect(names(classTable())).toEqual(['Bank accounts', 'Bonds', 'Funds', 'Shares', 'Net worth'])
    fireEvent.click(sortButton(classTable(), 'Class'))
    expect(header(classTable(), 'Class').getAttribute('aria-sort')).toBe('descending')
    expect(names(classTable())).toEqual(['Shares', 'Funds', 'Bonds', 'Bank accounts', 'Net worth'])
    expect(header(classTable(), 'Change').getAttribute('aria-sort')).toBe('none')
  })

  it('opens sorted by Change with the biggest rise first, and a click puts the biggest fall first', () => {
    renderReview()
    // Changes: funds +500, shares +500 (class was 2,000 last week), cash +500, bonds 0; ties keep the class order.
    expect(header(classTable(), 'Change').getAttribute('aria-sort')).toBe('descending')
    expect(names(classTable())).toEqual(['Funds', 'Shares', 'Bank accounts', 'Bonds', 'Net worth'])
    fireEvent.click(sortButton(classTable(), 'Change'))
    expect(header(classTable(), 'Change').getAttribute('aria-sort')).toBe('ascending')
    expect(names(classTable())[0]).toBe('Bonds')
    expect(names(classTable()).slice(-1)).toEqual(['Net worth'])
  })

  it('sorts the Invest portfolio card and keeps its total last', () => {
    renderReview()
    fireEvent.click(sortButton(investTable(), 'Last week'))
    expect(names(investTable())).toEqual(['Funds', 'Bonds', 'Shares', 'Invest portfolio'])
    fireEvent.click(sortButton(investTable(), 'Last week'))
    expect(names(investTable())).toEqual(['Shares', 'Bonds', 'Funds', 'Invest portfolio'])
  })

  it('opens Biggest changes sorted by Change, biggest rise first, and a click puts the biggest fall first', () => {
    const prev = detail(1, '2026-11-07', [item(1, 'Alpha', 'fund', '1000.0000'), item(2, 'Beta', 'fund', '9000.0000'), item(3, 'Gamma', 'fund', '1000.0000')])
    const draft = detail(2, '2026-11-14', [item(1, 'Alpha', 'fund', '1100.0000'), item(2, 'Beta', 'fund', '4000.0000'), item(3, 'Gamma', 'fund', '1300.0000')])
    renderReview(draft, prev)
    expect(header(biggestTable(), 'Change').getAttribute('aria-sort')).toBe('descending')
    expect(firstWords(biggestTable())).toEqual(['Gamma', 'Alpha', 'Beta'])
    fireEvent.click(sortButton(biggestTable(), 'Change'))
    expect(header(biggestTable(), 'Change').getAttribute('aria-sort')).toBe('ascending')
    expect(firstWords(biggestTable())).toEqual(['Beta', 'Alpha', 'Gamma'])
  })

  it('sorts Biggest changes by another column and keeps the class filter working', () => {
    renderReview()
    // Default: change descending, ties keep their order.
    expect(firstWords(biggestTable())[0]).toBe('Debit')
    fireEvent.click(sortButton(biggestTable(), 'Position'))
    expect(header(biggestTable(), 'Position').getAttribute('aria-sort')).toBe('ascending')
    expect(firstWords(biggestTable())).toEqual(['Debit', 'Gov', 'Index', 'Large'])
    fireEvent.click(sortButton(biggestTable(), 'This week'))
    expect(firstWords(biggestTable())).toEqual(['Index', 'Gov', 'Large', 'Debit'])
    fireEvent.click(screen.getByRole('button', { name: 'Funds' }))
    expect(firstWords(biggestTable())).toEqual(['Index'])
    expect(header(biggestTable(), 'This week').getAttribute('aria-sort')).toBe('descending')
  })

  it('compares decimals exactly, not as floats', () => {
    const big = (a: string, b: string) => detail(2, '2026-11-14', [item(1, 'Alpha', 'fund', a), item(2, 'Beta', 'fund', b)])
    renderReview(big('9007199254740993.0100', '9007199254740993.0200'), detail(1, '2026-11-07', [item(1, 'Alpha', 'fund', '1'), item(2, 'Beta', 'fund', '1')]))
    fireEvent.click(sortButton(biggestTable(), 'This week'))
    expect(firstWords(biggestTable())).toEqual(['Beta', 'Alpha'])
  })
})
