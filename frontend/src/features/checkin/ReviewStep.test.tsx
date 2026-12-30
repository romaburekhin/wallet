import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { components } from '@/api/schema'
import { decimalSum } from '@/lib/money'
import { ReviewStep } from './ReviewStep'

afterEach(cleanup)

type Detail = components['schemas']['SnapshotDetail']
type Item = components['schemas']['SnapshotItemRead']
type AssetClass = components['schemas']['AssetClass']

const item = (id: number, name: string, asset_class: AssetClass, value: string): Item => ({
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
  in_invest_portfolio: false,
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
    totals: {
      assets_base: sum(items.filter((i) => i.asset_class !== 'liability')),
      liabilities_base: sum(items.filter((i) => i.asset_class === 'liability')),
      net_worth_base: sum(items),
    },
    items,
    by_asset_class: classes.map((c) => ({ asset_class: c, value_base: sum(items.filter((i) => i.asset_class === c)) })),
    by_currency: [{ ccy: 'RUB', value_ccy: sum(items), value_base: sum(items) }],
    issues: [],
    previous_id: null,
    reopened: false,
  } as Detail
}

// Last week: crypto is absent (zero), the fund disappears. This week: the card moves by 0.3 (rounds to zero),
// the debt shrinks, crypto appears.
const PREVIOUS = detail(1, '2026-11-07', [
  item(1, 'Debit card', 'bank_cash', '1000.0000'),
  item(2, 'Mortgage', 'liability', '-250000.0000'),
  item(3, 'Index fund', 'fund', '500.0000'),
])
const DRAFT = detail(2, '2026-11-14', [
  item(1, 'Debit card', 'bank_cash', '1000.3000'),
  item(2, 'Mortgage', 'liability', '-200000.0000'),
  item(4, 'Bitcoin', 'crypto', '100.0000'),
])

function renderReview(previous: Detail | undefined) {
  render(<ReviewStep draft={DRAFT} previous={previous} history={undefined} blocker={null} finalizing={false} error={null} onBack={vi.fn()} onFinalize={vi.fn()} />)
}

const classTable = () => screen.getByRole('table', { name: 'Changes by asset class' })
const rowOf = (table: HTMLElement, header: string | RegExp) => within(table).getByRole('rowheader', { name: header }).closest('tr')!
const cells = (row: HTMLElement) => within(row).getAllByRole('cell')

describe('ReviewStep: Changes by asset class', () => {
  it('sorts classes by change, biggest rise first, with Net worth last', () => {
    renderReview(PREVIOUS)
    const headers = within(classTable()).getAllByRole('rowheader').map((h) => h.textContent)
    // A shrinking liability is a rise; the vanished fund is the biggest fall.
    expect(headers).toEqual(['Liabilities', 'Crypto', 'Bank accounts', 'Funds', 'Net worth'])
  })

  it('uses draft as "this week" and previous as "last week"', () => {
    renderReview(PREVIOUS)
    const [last, now, change] = cells(rowOf(classTable(), 'Liabilities')).map((c) => c.textContent)
    expect(last).toBe('-₽250,000')
    expect(now).toBe('-₽200,000')
    expect(change).toBe('+₽50,000')
  })

  it('shows a dash for a class that was zero last week', () => {
    renderReview(PREVIOUS)
    const crypto = cells(rowOf(classTable(), 'Crypto'))
    expect(crypto[3].textContent).toBe('—')
  })

  it('shows the net worth row from the totals', () => {
    renderReview(PREVIOUS)
    const [last, now, change] = cells(rowOf(classTable(), 'Net worth')).map((c) => c.textContent)
    expect(last).toBe('-₽248,500')
    expect(now).toBe('-₽198,900')
    expect(change).toBe('+₽49,600')
  })

  it('colours a shrinking liability green and a vanished class red', () => {
    renderReview(PREVIOUS)
    expect(cells(rowOf(classTable(), 'Liabilities'))[2].className).toContain('text-positive')
    expect(cells(rowOf(classTable(), 'Funds'))[2].className).toContain('text-negative')
  })

  it('is not shown without a previous snapshot', () => {
    renderReview(undefined)
    expect(screen.queryByRole('table', { name: 'Changes by asset class' })).toBeNull()
    expect(screen.queryByText('Changes by asset class')).toBeNull()
  })

  it('mutes a delta that rounds to zero in both tables', () => {
    renderReview(PREVIOUS)
    const inClassTable = cells(rowOf(classTable(), 'Bank accounts'))[2]
    expect(inClassTable.textContent).toBe('₽0')
    expect(inClassTable.className).toContain('text-muted-foreground')

    const positions = screen.getByRole('table', { name: 'Biggest changes vs last week' })
    const inPositionTable = cells(rowOf(positions, /^Debit card/))[2]
    expect(inPositionTable.textContent).toBe('₽0')
    expect(inPositionTable.className).toContain('text-muted-foreground')
    expect(inPositionTable.className).not.toContain('text-positive')
  })
})

describe('ReviewStep: position cell', () => {
  const position = (id: number, name: string, institution: string | null): components['schemas']['PositionRead'] =>
    ({ id, name, asset_class: 'bank_cash', ccy: 'RUB', institution, is_active: true, in_invest_portfolio: false }) as components['schemas']['PositionRead']

  it('shows the bank and the currency next to the name, and leaves the bank out when there is none', () => {
    const usd = { ...DRAFT, items: DRAFT.items.map((i) => (i.position_id === 1 ? { ...i, ccy: 'USD' } : i)) }
    render(
      <ReviewStep
        draft={usd}
        previous={PREVIOUS}
        history={undefined}
        positions={[position(1, 'Debit card', 'Test Bank'), position(2, 'Mortgage', null), position(4, 'Bitcoin', null)]}
        blocker={null}
        finalizing={false}
        error={null}
        onBack={vi.fn()}
        onFinalize={vi.fn()}
      />,
    )
    const table = screen.getByRole('table', { name: 'Biggest changes vs last week' })
    const detail = (name: RegExp) => within(rowOf(table, name)).getByTestId('position-detail').textContent
    expect(detail(/^Debit card/)).toBe('Test Bank · USD')
    expect(detail(/^Mortgage/)).toBe('RUB') // no bank: just the currency
    expect(within(rowOf(table, /^Bitcoin/)).getByText('new')).toBeTruthy()
  })

  it('shows only the currency while the positions are still loading', () => {
    renderReview(PREVIOUS)
    const table = screen.getByRole('table', { name: 'Biggest changes vs last week' })
    expect(within(rowOf(table, /^Debit card/)).getByTestId('position-detail').textContent).toBe('RUB')
  })
})

describe('ReviewStep: card order and issues', () => {
  const withIssues = (issues: Detail['issues']): Detail => ({ ...DRAFT, issues })
  const show = (draft: Detail) =>
    render(<ReviewStep draft={draft} previous={PREVIOUS} history={undefined} blocker={null} finalizing={false} error={null} onBack={vi.fn()} onFinalize={vi.fn()} />)
  const large = { code: 'large_change' as const, position_id: 2, message: 'Mortgage changed by +₽50,000 since the previous snapshot (-₽250,000 to -₽200,000).' }
  const negative = { code: 'negative_balance' as const, position_id: 1, message: 'Debit card has a negative balance (-₽1,235).' }

  it('orders the cards: totals, trend, class changes, biggest changes, class and currency breakdowns, issues', () => {
    show(withIssues([]))
    const titles = screen
      .getAllByText(/^(Review|Net worth, recent weeks|By asset class|By currency|Changes by asset class|Biggest changes vs last week|Issues to look at)$/)
      .map((e) => e.textContent)
    expect(titles).toEqual(['Review', 'Net worth, recent weeks', 'Changes by asset class', 'Biggest changes vs last week', 'By asset class', 'By currency', 'Issues to look at'])
  })

  it('does not list a large change under Issues, and says nothing looks off when only that is left', () => {
    show(withIssues([large]))
    expect(screen.getByText('Nothing looks off.')).toBeTruthy()
    expect(screen.queryByText(large.message)).toBeNull()
  })

  it('lists the other issues and leaves the large change out', () => {
    show(withIssues([large, negative]))
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === negative.message)).toBeTruthy()
    expect(screen.queryByText(large.message)).toBeNull()
    expect(screen.queryByText('Nothing looks off.')).toBeNull()
  })

  it('highlights a large-change row neutrally, with no red marker', () => {
    show(withIssues([large]))
    const row = within(screen.getByRole('table', { name: 'Biggest changes vs last week' })).getByText('Mortgage').closest('tr')!
    expect(within(row).getByTestId('large-change').textContent).toBe('Large change')
    expect(row.className).toContain('bg-highlight')
    expect(row.className).not.toContain('negative')
    expect(row.querySelector('.text-negative')).toBeNull()
    expect(row.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('ReviewStep: Biggest changes filter', () => {
  // Twelve shares, one bank account and two crypto rows: the shares alone need "Show all".
  const shares = Array.from({ length: 12 }, (_, k) => k + 1)
  const prev = detail(1, '2026-11-07', [
    ...shares.map((n) => item(n, `Share ${n}`, 'share', '1000.0000')),
    item(20, 'Card', 'bank_cash', '500.0000'),
    item(30, 'Coin', 'crypto', '100.0000'),
  ])
  const now = detail(2, '2026-11-14', [
    ...shares.map((n) => item(n, `Share ${n}`, 'share', String(1000 + n * 10) + '.0000')),
    item(20, 'Card', 'bank_cash', '900.0000'),
    item(30, 'Coin', 'crypto', '150.0000'),
    item(31, 'Token', 'crypto', '20.0000'),
  ])
  const show = () => render(<ReviewStep draft={now} previous={prev} history={undefined} blocker={null} finalizing={false} error={null} onBack={vi.fn()} onFinalize={vi.fn()} />)
  const chips = () => within(screen.getByRole('group', { name: 'Biggest changes filter' })).getAllByRole('button')
  const chip = (name: string) => within(screen.getByRole('group', { name: 'Biggest changes filter' })).getByRole('button', { name })
  const table = () => screen.getByRole('table', { name: 'Biggest changes vs last week' })
  const bodyRows = () => within(table()).getAllByRole('row').slice(1)

  it('has All and one chip per class present, in the class order, with All selected', () => {
    show()
    expect(chips().map((b) => b.textContent)).toEqual(['All', 'Bank accounts', 'Shares', 'Crypto'])
    expect(chip('All').getAttribute('aria-pressed')).toBe('true')
    expect(chip('Shares').getAttribute('aria-pressed')).toBe('false')
    // The class colour dot is decoration.
    expect(chip('Shares').querySelector('[aria-hidden="true"]')).toBeTruthy()
    expect(chip('All').querySelector('span')).toBeNull()
  })

  it('shows the top 10 of everything by default', () => {
    show()
    expect(bodyRows()).toHaveLength(10)
    expect(screen.getByRole('button', { name: 'Show all 15' })).toBeTruthy()
  })

  it('narrows the table to one class, single-select, and counts the filtered rows', () => {
    show()
    fireEvent.click(chip('Crypto'))
    expect(chip('Crypto').getAttribute('aria-pressed')).toBe('true')
    expect(chip('All').getAttribute('aria-pressed')).toBe('false')
    expect(bodyRows().map((r) => within(r).getByRole('rowheader').textContent)).toEqual([expect.stringContaining('Coin'), expect.stringContaining('Token')])
    // Two rows: no "Show all" at all.
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()

    fireEvent.click(chip('Shares'))
    expect(chip('Crypto').getAttribute('aria-pressed')).toBe('false')
    expect(bodyRows()).toHaveLength(10)
    expect(screen.getByRole('button', { name: 'Show all 12' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }))
    expect(bodyRows()).toHaveLength(12)
    expect(screen.getByRole('button', { name: 'Show top 10' })).toBeTruthy()
  })

  it('goes back to the top 10 when the filter changes, and All shows every class again', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 15' }))
    expect(bodyRows()).toHaveLength(15)
    fireEvent.click(chip('Shares'))
    expect(bodyRows()).toHaveLength(10)
    fireEvent.click(chip('All'))
    expect(chip('All').getAttribute('aria-pressed')).toBe('true')
    expect(bodyRows()).toHaveLength(10)
    expect(screen.getByRole('button', { name: 'Show all 15' })).toBeTruthy()
  })

  it('keeps the large-change highlight inside a filter', () => {
    const flagged = { ...now, issues: [{ code: 'large_change' as const, position_id: 20, message: 'Card changed a lot' }] }
    render(<ReviewStep draft={flagged} previous={prev} history={undefined} blocker={null} finalizing={false} error={null} onBack={vi.fn()} onFinalize={vi.fn()} />)
    fireEvent.click(chip('Bank accounts'))
    const rows = bodyRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].className).toContain('bg-highlight')
    expect(within(rows[0]).getByTestId('large-change')).toBeTruthy()
  })
})

describe('ReviewStep: Invest portfolio chip', () => {
  const flag = (i: Item, on = true): Item => ({ ...i, in_invest_portfolio: on })
  // Position 1 is in the portfolio both weeks, 2 only last week, 3 only this week, 4 never; twelve funds are flagged both weeks.
  const extra = Array.from({ length: 12 }, (_, k) => 10 + k)
  const prev = detail(1, '2026-11-07', [
    flag(item(1, 'Both', 'share', '1000.0000')),
    flag(item(2, 'Was', 'share', '1000.0000')),
    item(3, 'Joined', 'share', '1000.0000'),
    item(4, 'Never', 'bank_cash', '1000.0000'),
    ...extra.map((n) => flag(item(n, `Extra ${n}`, 'fund', '1000.0000'))),
  ])
  const now = detail(2, '2026-11-14', [
    flag(item(1, 'Both', 'share', '1100.0000')),
    item(2, 'Was', 'share', '1200.0000'),
    flag(item(3, 'Joined', 'share', '1300.0000')),
    item(4, 'Never', 'bank_cash', '1400.0000'),
    ...extra.map((n) => flag(item(n, `Extra ${n}`, 'fund', String(1000 + n) + '.0000'))),
  ])
  const show = () => render(<ReviewStep draft={now} previous={prev} history={undefined} blocker={null} finalizing={false} error={null} onBack={vi.fn()} onFinalize={vi.fn()} />)
  const group = () => within(screen.getByRole('group', { name: 'Biggest changes filter' }))
  const names = () =>
    within(screen.getByRole('table', { name: 'Biggest changes vs last week' }))
      .getAllByRole('row')
      .slice(1)
      .map((r) => within(r).getByRole('rowheader').textContent!)

  it('sits right after All and keeps the group single-select', () => {
    show()
    expect(group().getAllByRole('button').map((b) => b.textContent).slice(0, 3)).toEqual(['All', 'Invest portfolio', 'Bank accounts'])
    fireEvent.click(group().getByRole('button', { name: 'Invest portfolio' }))
    expect(group().getByRole('button', { name: 'Invest portfolio' }).getAttribute('aria-pressed')).toBe('true')
    expect(group().getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(group().getByRole('button', { name: 'Shares' }))
    expect(group().getByRole('button', { name: 'Invest portfolio' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('is not offered when no row is flagged', () => {
    const none = detail(2, '2026-11-14', now.items.map((i) => flag(i, false)))
    const before = detail(1, '2026-11-07', prev.items.map((i) => flag(i, false)))
    render(<ReviewStep draft={none} previous={before} history={undefined} blocker={null} finalizing={false} error={null} onBack={vi.fn()} onFinalize={vi.fn()} />)
    expect(group().queryByRole('button', { name: 'Invest portfolio' })).toBeNull()
  })

  it('keeps positions flagged this week or last week, counts them, and sorts within', () => {
    show()
    fireEvent.click(group().getByRole('button', { name: 'Invest portfolio' }))
    // 15 flagged positions (Both, Was, Joined and twelve funds): top 10, then all.
    expect(names()).toHaveLength(10)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 15' }))
    const all = names().join('|')
    expect(all).toContain('Both')
    expect(all).toContain('Was')
    expect(all).toContain('Joined')
    expect(all).not.toContain('Never')
    fireEvent.click(within(screen.getByRole('table', { name: 'Biggest changes vs last week' })).getByRole('button', { name: /^Change %/ }))
    expect(names()).toHaveLength(15)
    expect(names()[0]).toContain('Joined')
  })
})
