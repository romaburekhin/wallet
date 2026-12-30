import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { components } from '@/api/schema'
import { BalancesGrid, type BalancesGridProps, type GridMeta } from './BalancesGrid'

type Item = components['schemas']['SnapshotItemRead']
type Position = components['schemas']['PositionRead']
type Instrument = components['schemas']['InstrumentRead']

beforeEach(() => window.localStorage.clear())
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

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

const balance = (id: number, name: string, value: string, extra: Partial<Item> = {}) => item(id, name, 'bank_cash', { value_ccy: value, value_base: value, ...extra })

function position(id: number, name: string, extra: Partial<Position> = {}): Position {
  return {
    id,
    name,
    asset_class: 'bank_cash',
    ccy: 'RUB',
    institution: null,
    instrument_id: null,
    counterparty: null,
    in_invest_portfolio: false,
    return_pct: 100,
    comment: null,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    ...extra,
  }
}

function instrument(id: number, ticker: string, extra: Partial<Instrument> = {}): Instrument {
  return { id, asset_class: 'share', ticker, isin: null, name: `${ticker} Inc`, ccy: 'RUB', face_value: null, price_source: 'manual', external_id: null, dates_manual: false, ...extra }
}

function metaOf(positions: Position[], instruments: Instrument[] = [], extra: Partial<GridMeta> = {}): GridMeta {
  return {
    positions: new Map(positions.map((p) => [p.id, p])),
    instruments: new Map(instruments.map((i) => [i.id, i])),
    banks: [...new Set(positions.map((p) => p.institution).filter((b): b is string => !!b))],
    currencies: ['RUB', 'USD'],
    onCurrency: vi.fn(),
    onBank: vi.fn(),
    onRenamePosition: vi.fn(async () => null),
    onRenameInstrument: vi.fn(async () => null),
    onTicker: vi.fn(async () => null),
    onRenameBank: vi.fn(async () => null),
    onUseExisting: vi.fn(async () => null),
    onInvest: vi.fn(),
    onEdit: vi.fn(),
    onUseAutoPrice: vi.fn(),
    priceBusy: false,
    investPending: new Map(),
    ...extra,
  }
}

const SHARES = ['share', 'bond', 'fund', 'crypto']

function renderGrid(overrides: Partial<BalancesGridProps> = {}) {
  const props: BalancesGridProps = {
    items: [],
    previous: new Map(),
    isPriced: (i) => SHARES.includes(i.asset_class),
    notes: {},
    rowErrors: {},
    issues: new Map(),
    texts: {},
    dirty: new Set(),
    errors: {},
    classTotals: new Map(),
    onText: vi.fn(),
    onPasteReject: vi.fn(),
    onCommit: vi.fn(),
    onRemove: vi.fn(),
    ...overrides,
  }
  const view = render(<BalancesGrid {...props} />)
  return { props, view }
}

/** The balance inputs in the order they appear on screen. */
const order = () => screen.getAllByLabelText(/: balance$/).map((el) => el.getAttribute('aria-label')!.replace(': balance', ''))
const header = (name: string) => screen.getByRole('columnheader', { name })
const sortButton = (name: string) => within(header(name)).getByRole('button', { name })

const ROWS = [balance(1, 'Zeta', '500.0000'), balance(2, 'Beta', '9.5000'), balance(3, 'Alpha', '1000.0000'), balance(4, 'Gamma', '-3.0000'), balance(5, 'Delta', '10.2500')]
const POSITIONS = [
  position(1, 'Zeta', { institution: 'Alpha Bank' }),
  position(2, 'Beta', { institution: 'Beta Bank' }),
  position(3, 'Alpha', { institution: 'Alpha Bank' }),
  position(4, 'Gamma', { institution: null }),
  position(5, 'Delta', { institution: 'Beta Bank' }),
]

describe('column sorting', () => {
  it('starts sorted by bank, then name, with rows that have no bank last', () => {
    renderGrid({ items: ROWS, meta: metaOf(POSITIONS) })
    expect(order()).toEqual(['Alpha', 'Zeta', 'Beta', 'Delta', 'Gamma'])
    expect(header('Bank').getAttribute('aria-sort')).toBe('ascending')
    expect(header('Name').getAttribute('aria-sort')).toBeNull()
  })

  it('a header click sorts ascending, the next click descending, and moves aria-sort', () => {
    renderGrid({ items: ROWS, meta: metaOf(POSITIONS) })
    fireEvent.click(sortButton('Name'))
    expect(order()).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma', 'Zeta'])
    expect(header('Name').getAttribute('aria-sort')).toBe('ascending')
    expect(header('Bank').getAttribute('aria-sort')).toBeNull()
    fireEvent.click(sortButton('Name'))
    expect(order()).toEqual(['Zeta', 'Gamma', 'Delta', 'Beta', 'Alpha'])
    expect(header('Name').getAttribute('aria-sort')).toBe('descending')
  })

  it('sorts bank descending with the names still ascending inside a bank', () => {
    renderGrid({ items: ROWS, meta: metaOf(POSITIONS) })
    fireEvent.click(sortButton('Bank')) // already the sort column: flips to descending
    expect(order()).toEqual(['Beta', 'Delta', 'Alpha', 'Zeta', 'Gamma'])
  })

  it('compares balances as decimals, not as text', () => {
    renderGrid({ items: ROWS, meta: metaOf(POSITIONS) })
    fireEvent.click(sortButton('Balance')) // numbers start with the biggest
    expect(order()).toEqual(['Alpha', 'Zeta', 'Delta', 'Beta', 'Gamma']) // 1000, 500, 10.25, 9.5, -3
    fireEvent.click(sortButton('Balance'))
    expect(order()).toEqual(['Gamma', 'Beta', 'Delta', 'Zeta', 'Alpha'])
  })

  it('sorts In RUB by the base value and Last week by last week in the row currency', () => {
    const items = [
      balance(1, 'Zeta', '5.0000', { value_base: '400.0000', ccy: 'USD' }),
      balance(2, 'Beta', '90.0000', { value_base: '90.0000' }),
    ]
    const previous = new Map([
      [1, balance(1, 'Zeta', '1000.0000', { ccy: 'USD' })],
      [2, balance(2, 'Beta', '80.0000')],
    ])
    renderGrid({ items, previous, meta: metaOf([position(1, 'Zeta'), position(2, 'Beta')]) })
    fireEvent.click(sortButton('In RUB'))
    fireEvent.click(sortButton('In RUB'))
    expect(order()).toEqual(['Beta', 'Zeta']) // ascending: 90 < 400 (the base value, not the dollars)
    fireEvent.click(sortButton('Last week'))
    expect(order()).toEqual(['Zeta', 'Beta']) // descending: 1000 > 80, each in its own currency
    fireEvent.click(sortButton('Last week'))
    expect(order()).toEqual(['Beta', 'Zeta'])
  })

  it('sorts every section by its own rows', () => {
    const items = [balance(1, 'Zeta', '1.0000'), balance(2, 'Alpha', '2.0000'), item(3, 'Yen', 'cash'), item(4, 'Ant', 'cash')]
    renderGrid({ items, meta: metaOf([position(1, 'Zeta'), position(2, 'Alpha'), position(3, 'Yen', { asset_class: 'cash' }), position(4, 'Ant', { asset_class: 'cash' })]) })
    expect(order()).toEqual(['Alpha', 'Zeta', 'Ant', 'Yen'])
    fireEvent.click(within(screen.getByRole('region', { name: 'Cash' })).getByRole('button', { name: 'Name' }))
    fireEvent.click(within(screen.getByRole('region', { name: 'Cash' })).getByRole('button', { name: 'Name' }))
    expect(order()).toEqual(['Zeta', 'Alpha', 'Yen', 'Ant']) // the choice is for the whole block
  })

  it('remembers the choice per block in localStorage', () => {
    const first = renderGrid({ items: ROWS, meta: metaOf(POSITIONS), sortId: 'cash' })
    fireEvent.click(sortButton('Balance'))
    expect(JSON.parse(window.localStorage.getItem('wallet.checkin.sort.cash')!)).toEqual({ key: 'balance', dir: 'desc' })
    first.view.unmount()

    renderGrid({ items: ROWS, meta: metaOf(POSITIONS), sortId: 'cash' })
    expect(header('Balance').getAttribute('aria-sort')).toBe('descending')
    expect(order()).toEqual(['Alpha', 'Zeta', 'Delta', 'Beta', 'Gamma'])
    cleanup()

    renderGrid({ items: ROWS, meta: metaOf(POSITIONS), sortId: 'deposits' }) // another block starts at the default
    expect(header('Bank').getAttribute('aria-sort')).toBe('ascending')
  })

  it('falls back to the default and keeps working when storage is blocked or holds garbage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    renderGrid({ items: ROWS, meta: metaOf(POSITIONS), sortId: 'cash' })
    expect(header('Bank').getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(sortButton('Name'))
    expect(header('Name').getAttribute('aria-sort')).toBe('ascending')
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.setItem('wallet.checkin.sort.cash', '{"key":"nope","dir":"up"}')
    renderGrid({ items: ROWS, meta: metaOf(POSITIONS), sortId: 'cash' })
    expect(header('Bank').getAttribute('aria-sort')).toBe('ascending')
  })

  it('keyboard navigation follows the sorted order', () => {
    renderGrid({ items: ROWS, meta: metaOf(POSITIONS) })
    fireEvent.click(sortButton('Name'))
    fireEvent.click(sortButton('Name')) // Zeta, Gamma, Delta, Beta, Alpha
    const input = (name: string) => screen.getByLabelText(`${name}: balance`) as HTMLInputElement
    input('Zeta').focus()
    fireEvent.keyDown(input('Zeta'), { key: 'Enter' })
    expect(document.activeElement).toBe(input('Gamma'))
    fireEvent.keyDown(input('Gamma'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(input('Delta'))
    fireEvent.keyDown(input('Delta'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(input('Gamma'))
    fireEvent.keyDown(input('Gamma'), { key: 'Tab' })
    expect(document.activeElement).toBe(input('Delta'))
  })
})

describe('Change column', () => {
  const previous = new Map<number, Item>([
    [1, balance(1, 'Up', '1000.0000')],
    [2, balance(2, 'Down', '1000.0000')],
    [3, balance(3, 'Same', '1000.0000')],
    [5, item(5, 'Stock', 'share', { qty: '10.00000000', price: '4.0000', value_ccy: '40.0000', value_base: '40.0000' })],
  ])
  const items = [
    balance(1, 'Up', '1200.0000'),
    balance(2, 'Down', '750.0000'),
    balance(3, 'Same', '1000.0000'),
    balance(4, 'Fresh', '300.0000'),
    item(5, 'Stock', 'share', { qty: '10.00000000', price: '5.0000', value_ccy: '50.0000', value_base: '50.0000' }),
  ]
  const rowOf = (name: string) => within(screen.getByLabelText(new RegExp(`^${name}: (balance|price)$`)).closest('tr')!)
  const changeCell = (name: string) => {
    const cells = rowOf(name).getAllByRole('cell')
    return cells[cells.length - 5] // Change, In RUB, Invest, Edit, Remove
  }

  it('shows this week minus last week, signed and coloured, with the percent under it', () => {
    renderGrid({ items, previous })
    expect(changeCell('Up').textContent).toBe('+₽200.00+20.0%')
    expect(changeCell('Up').querySelector('span')!.className).toContain('text-positive')
    expect(changeCell('Down').textContent).toBe('-₽250.00-25.0%')
    expect(changeCell('Down').querySelector('span')!.className).toContain('text-negative')
    expect(changeCell('Same').textContent).toBe('₽0.00')
    // A security has the same Change cell; last week moves under Value.
    expect(changeCell('Stock').textContent).toBe('+₽10.00+25.0%')
    expect(changeCell('Stock').querySelector('span')!.className).toContain('text-positive')
    const shares = within(screen.getByRole('region', { name: 'Shares' }))
    expect(shares.getByRole('columnheader', { name: 'Change' })).toBeTruthy()
    expect(shares.queryByRole('columnheader', { name: 'Last week' })).toBeNull()
  })

  it('security rows: new and a dash like balances, last week as a muted line under Value', () => {
    const stockItems = [items[4], item(6, 'Fresh', 'share', { qty: '2', price: '5.0000', value_ccy: '10.0000', value_base: '10.0000' })]
    renderGrid({ items: stockItems, previous })
    expect(changeCell('Fresh').textContent).toBe('new')
    const line = rowOf('Stock').getByTestId('last-week-line')
    expect(line.textContent).toBe('was ₽40')
    expect(line.getAttribute('title')).toBe('10 x 4')
    expect(line.className).toContain('whitespace-nowrap')
    expect(rowOf('Fresh').queryByTestId('last-week-line')).toBeNull()
    cleanup()
    renderGrid({ items: stockItems, previous: new Map() })
    expect(changeCell('Stock').textContent).toBe('—')
    expect(screen.queryByTestId('last-week-line')).toBeNull()
  })

  it('sorts securities by the change, rows without one last', () => {
    const shares = [
      item(5, 'Stock', 'share', { qty: '10', price: '5.0000', value_ccy: '50.0000', value_base: '50.0000' }),
      item(6, 'Fresh', 'share', { qty: '2', price: '5.0000', value_ccy: '10.0000', value_base: '10.0000' }),
      item(7, 'Lower', 'share', { qty: '10', price: '3.0000', value_ccy: '30.0000', value_base: '30.0000' }),
    ]
    const prev = new Map<number, Item>([
      [5, item(5, 'Stock', 'share', { qty: '10', price: '4.0000', value_ccy: '40.0000', value_base: '40.0000' })],
      [7, item(7, 'Lower', 'share', { qty: '10', price: '4.0000', value_ccy: '40.0000', value_base: '40.0000' })],
    ])
    renderGrid({ items: shares, previous: prev })
    const names = () => screen.getAllByLabelText(/: price$/).map((el) => el.getAttribute('aria-label')!.replace(': price', ''))
    fireEvent.click(sortButton('Change'))
    expect(names()).toEqual(['Stock', 'Lower', 'Fresh'])
    fireEvent.click(sortButton('Change'))
    expect(names()).toEqual(['Lower', 'Stock', 'Fresh'])
  })

  it('sorts Change on the RUB difference, so a USD row and a RUB row order sensibly', () => {
    // USD: +$1 is +RUB 80; RUB: +RUB 50. In row currency the USD change (1) looks smaller.
    const usd = item(5, 'Dollar', 'share', { qty: '1', price: '11.0000', value_ccy: '11.0000', value_base: '880.0000', ccy: 'USD', fx_rate: '80.00000000' })
    const rub = item(6, 'Ruble', 'share', { qty: '1', price: '150.0000', value_ccy: '150.0000', value_base: '150.0000' })
    const prev = new Map<number, Item>([
      [5, item(5, 'Dollar', 'share', { qty: '1', price: '10.0000', value_ccy: '10.0000', value_base: '800.0000', ccy: 'USD', fx_rate: '80.00000000' })],
      [6, item(6, 'Ruble', 'share', { qty: '1', price: '100.0000', value_ccy: '100.0000', value_base: '100.0000' })],
    ])
    renderGrid({ items: [usd, rub], previous: prev })
    const names = () => screen.getAllByLabelText(/: price$/).map((el) => el.getAttribute('aria-label')!.replace(': price', ''))
    fireEvent.click(sortButton('Change'))
    expect(names()).toEqual(['Dollar', 'Ruble'])
    fireEvent.click(sortButton('Change'))
    expect(names()).toEqual(['Ruble', 'Dollar'])
  })

  it('sorts Change on the row-currency change, not on an FX move: a falling CNY bond stays below a rising RUB one', () => {
    // CNY: -¥1 at a rate that went 10 -> 11, so the RUB value still rose (1000 -> 1089). RUB: +₽5.
    const cny = item(5, 'Yuan bond', 'bond', { qty: '1', price: '99.0000', value_ccy: '99.0000', value_base: '1089.0000', ccy: 'CNY', fx_rate: '11.00000000' })
    const rub = item(6, 'Ruble bond', 'bond', { qty: '1', price: '105.0000', value_ccy: '105.0000', value_base: '105.0000' })
    const prev = new Map<number, Item>([
      [5, item(5, 'Yuan bond', 'bond', { qty: '1', price: '100.0000', value_ccy: '100.0000', value_base: '1000.0000', ccy: 'CNY', fx_rate: '10.00000000' })],
      [6, item(6, 'Ruble bond', 'bond', { qty: '1', price: '100.0000', value_ccy: '100.0000', value_base: '100.0000' })],
    ])
    renderGrid({ items: [cny, rub], previous: prev })
    const names = () => screen.getAllByLabelText(/: price$/).map((el) => el.getAttribute('aria-label')!.replace(': price', ''))
    fireEvent.click(sortButton('Change'))
    expect(names()).toEqual(['Ruble bond', 'Yuan bond'])
  })

  it('falls back to Bank ascending when the stored sort is on a column the block lacks', () => {
    window.localStorage.setItem('wallet.checkin.sort.shares', JSON.stringify({ key: 'last', dir: 'desc' }))
    const shares = [1, 2].map((n) => item(n, `Stock ${n}`, 'share', { qty: '10', price: '5.0000', value_ccy: '50.0000', value_base: '50.0000' }))
    renderGrid({ items: shares, sortId: 'shares' })
    expect(header('Bank').getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(sortButton('Bank'))
    expect(header('Bank').getAttribute('aria-sort')).toBe('descending')
  })

  it('says new for a row with no last week, and a dash when there is no last week at all', () => {
    renderGrid({ items, previous })
    expect(changeCell('Fresh').textContent).toBe('new')
    cleanup()
    renderGrid({ items, previous: new Map() })
    expect(changeCell('Up').textContent).toBe('—')
    expect(changeCell('Fresh').textContent).toBe('—')
  })

  it('uses the row currency and drops the cents on big changes', () => {
    const usd = [balance(1, 'Dollars', '25000.5000', { ccy: 'USD', value_base: '2000000.0000' })]
    renderGrid({ items: usd, previous: new Map([[1, balance(1, 'Dollars', '20000.2500', { ccy: 'USD' })]]) })
    expect(changeCell('Dollars').textContent).toBe('+$5,000+25.0%')
  })

  it('sorts by the change, rows without one last', () => {
    renderGrid({ items: items.filter((i) => i.asset_class === 'bank_cash'), previous })
    fireEvent.click(sortButton('Change'))
    expect(order()).toEqual(['Up', 'Same', 'Down', 'Fresh'])
    fireEvent.click(sortButton('Change'))
    expect(order()).toEqual(['Down', 'Same', 'Up', 'Fresh'])
  })
})

describe('changed-cell marker', () => {
  const previous = new Map<number, Item>([
    [1, balance(1, 'Up', '1000.0000')],
    [2, balance(2, 'Same', '1000.0000')],
    [5, item(5, 'Stock', 'share', { qty: '10.00000000', price: '4.0000', value_ccy: '40.0000', value_base: '40.0000' })],
  ])
  const marked = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).hasAttribute('data-changed')

  it('marks the balance, quantity or price that differs from last week, and only that', () => {
    renderGrid({
      items: [
        balance(1, 'Up', '1200.0000'),
        balance(2, 'Same', '1000.0000'),
        item(5, 'Stock', 'share', { qty: '10.00000000', price: '5.0000', value_ccy: '50.0000', value_base: '50.0000' }),
      ],
      previous,
    })
    expect(marked('Up: balance')).toBe(true)
    expect((screen.getByLabelText('Up: balance') as HTMLInputElement).className).toMatch(/ring-1 ring-primary\/40/)
    expect((screen.getByLabelText('Up: balance') as HTMLInputElement).className).toContain('font-medium')
    expect(marked('Same: balance')).toBe(false)
    expect(marked('Stock: quantity')).toBe(false)
    expect(marked('Stock: price')).toBe(true)
  })

  it('compares as decimals: 1000.0000 and 1000 are the same', () => {
    renderGrid({ items: [balance(2, 'Same', '1000')], previous })
    expect(marked('Same: balance')).toBe(false)
  })

  it('marks every cell of a row that has no last week', () => {
    renderGrid({ items: [balance(7, 'Fresh', '0.0000'), item(8, 'New stock', 'share', { qty: '1.00000000', price: '2.0000', value_ccy: '2.0000', value_base: '2.0000' })], previous })
    expect(marked('Fresh: balance')).toBe(true)
    expect(marked('New stock: quantity')).toBe(true)
    expect(marked('New stock: price')).toBe(true)
  })

  it('marks nothing when there is no last week to compare with', () => {
    renderGrid({ items: [balance(7, 'Fresh', '5.0000')], previous: new Map() })
    expect(marked('Fresh: balance')).toBe(false)
  })

  it('leaves the large-change row highlight as it was', () => {
    const issues = new Map([[1, [{ code: 'large_change', message: 'Up 20%', position_id: 1 } as components['schemas']['SnapshotIssue']]]])
    renderGrid({ items: [balance(1, 'Up', '1200.0000')], previous, issues })
    expect(screen.getByLabelText('Up: balance').closest('tr')!.className).toContain('bg-highlight')
    expect(marked('Up: balance')).toBe(true)
  })
})

describe('price origin links', () => {
  const rows: [string, Item['price_origin'], Partial<Instrument>][] = [
    ['Moexco', 'moex', { price_source: 'moex', external_id: 'MOEXCO' }],
    ['Yahooco', 'yahoo', { price_source: 'yahoo', external_id: 'YHOO' }],
    ['Coinco', 'coingecko', { price_source: 'coingecko', external_id: 'some-coin' }],
    ['Bondco', 'face_value', { price_source: 'moex', external_id: 'BOND1' }],
    ['Handco', 'manual', { price_source: 'moex', external_id: 'HAND' }],
    ['Carryco', 'carried', { price_source: 'moex', external_id: 'CARRY' }],
  ]
  const items = rows.map(([name, origin], i) => item(i + 1, name, 'share', { qty: '1.00000000', price: '2.0000', value_ccy: '2.0000', value_base: '2.0000', price_origin: origin, price_date: '2026-11-20' }))
  const positions = rows.map(([name], i) => position(i + 1, name, { asset_class: 'share', instrument_id: i + 1 }))
  const instruments = rows.map(([name, , extra], i) => instrument(i + 1, name.toUpperCase(), { name, ...extra }))

  function originOf(name: string) {
    const price = screen.getByLabelText(`${name}: price`)
    return price.closest('td')!.querySelector('[id^="price-origin-"]')!
  }

  it('links MOEX, Yahoo, CoinGecko and face value to the source page in a new tab', () => {
    renderGrid({ items, meta: metaOf(positions, instruments) })
    const expected: Record<string, string> = {
      Moexco: 'https://www.moex.com/ru/issue.aspx?code=MOEXCO',
      Yahooco: 'https://finance.yahoo.com/quote/YHOO',
      Coinco: 'https://www.coingecko.com/en/coins/some-coin',
      Bondco: 'https://www.moex.com/ru/issue.aspx?code=BOND1',
    }
    for (const [name, href] of Object.entries(expected)) {
      const link = originOf(name).querySelector('a')!
      expect(link.getAttribute('href')).toBe(href)
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })

  it('keeps manual and last-week labels as plain text, and also without an external id', () => {
    renderGrid({ items, meta: metaOf(positions, instruments) })
    expect(originOf('Handco').querySelector('a')).toBeNull()
    expect(originOf('Handco').textContent).toContain('manual')
    expect(originOf('Carryco').querySelector('a')).toBeNull()
    expect(originOf('Carryco').textContent).toContain('last week')
    cleanup()
    renderGrid({ items, meta: metaOf(positions, instruments.map((i) => ({ ...i, external_id: null }))) })
    expect(originOf('Moexco').querySelector('a')).toBeNull()
  })
})

describe('Use existing instrument', () => {
  const items = [item(1, 'Mine', 'share', { qty: '3.00000000', price: '2.0000', value_ccy: '6.0000', value_base: '6.0000' })]
  const positions = [
    position(1, 'Mine', { asset_class: 'share', instrument_id: 1 }),
    position(2, 'Other account', { asset_class: 'share', instrument_id: 2 }),
    position(3, 'Third account', { asset_class: 'share', instrument_id: 2 }),
  ]
  const instruments = [instrument(1, 'AAA', { name: 'Mine Inc' }), instrument(2, 'BBB', { name: 'Shared Inc' }), instrument(3, 'BBB', { name: 'Dollar Inc', ccy: 'USD' })]
  const duplicate = 'Instrument or position already exists'

  async function typeTicker(meta: GridMeta, ticker: string) {
    renderGrid({ items, meta })
    fireEvent.click(screen.getByRole('button', { name: 'Edit ticker of Mine Inc' }))
    const input = screen.getByLabelText('Mine Inc: ticker')
    fireEvent.change(input, { target: { value: ticker } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }

  it('offers the existing instrument with the same ticker and currency when the ticker is taken', async () => {
    const meta = metaOf(positions, instruments, { onTicker: vi.fn(async () => duplicate) })
    await typeTicker(meta, 'BBB')
    const button = await screen.findByRole('button', { name: 'Use existing BBB' })
    expect(screen.getByText('Shared with Other account, Third account')).toBeTruthy()
    fireEvent.click(button)
    expect(meta.onUseExisting).toHaveBeenCalledWith(positions[0], instruments[1]) // the RUB one, not the USD BBB
  })

  it('shows the failure of linking inline and keeps the button', async () => {
    const meta = metaOf(positions, instruments, { onTicker: vi.fn(async () => duplicate), onUseExisting: vi.fn(async () => 'Instrument not found') })
    await typeTicker(meta, 'BBB')
    fireEvent.click(await screen.findByRole('button', { name: 'Use existing BBB' }))
    await waitFor(() => expect(screen.getByText('Instrument not found')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Use existing BBB' })).toBeTruthy()
  })

  it('offers nothing when no instrument has that ticker in this currency, or for another error', async () => {
    const meta = metaOf(positions, [instruments[0], instruments[2]], { onTicker: vi.fn(async () => duplicate) })
    await typeTicker(meta, 'BBB')
    await screen.findByText(duplicate)
    expect(screen.queryByRole('button', { name: /Use existing/ })).toBeNull()
    cleanup()
    const other = metaOf(positions, instruments, { onTicker: vi.fn(async () => 'Request failed (HTTP 500)') })
    await typeTicker(other, 'BBB')
    await screen.findByText('Request failed (HTTP 500)')
    expect(screen.queryByRole('button', { name: /Use existing/ })).toBeNull()
  })
})

describe('Rename bank', () => {
  const rows = [balance(1, 'Card', '5.0000')]
  const positions = [position(1, 'Card', { institution: 'Old Bank' }), position(2, 'No bank')]

  function openDialog(meta: GridMeta) {
    renderGrid({ items: rows, meta })
    fireEvent.change(screen.getByLabelText('Card: bank'), { target: { value: '__rename_bank__' } })
    return screen.getByRole('dialog', { name: 'Rename bank' })
  }

  it('offers "Rename bank…" only when the position has a bank', () => {
    renderGrid({ items: [balance(1, 'Card', '5.0000'), balance(2, 'No bank', '1.0000')], meta: metaOf(positions) })
    expect([...(screen.getByLabelText('Card: bank') as HTMLSelectElement).options].map((o) => o.textContent)).toContain('Rename bank…')
    expect([...(screen.getByLabelText('No bank: bank') as HTMLSelectElement).options].map((o) => o.textContent)).not.toContain('Rename bank…')
  })

  it('renames from the current name to the typed one and closes', async () => {
    const meta = metaOf(positions)
    const dialog = openDialog(meta)
    expect((within(dialog).getByLabelText('Current bank name') as HTMLInputElement).value).toBe('Old Bank')
    const to = within(dialog).getByLabelText('New bank name')
    fireEvent.change(to, { target: { value: '  New Bank ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(meta.onRenameBank).toHaveBeenCalledWith('Old Bank', 'New Bank')
  })

  it('keeps the dialog open and shows the 404 or 409 message inline', async () => {
    const meta = metaOf(positions, [], { onRenameBank: vi.fn(async () => 'A position named "Card" in RUB already exists at New Bank') })
    const dialog = openDialog(meta)
    fireEvent.change(within(dialog).getByLabelText('New bank name'), { target: { value: 'New Bank' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }))
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/already exists at New Bank/)
    expect(screen.getByRole('dialog', { name: 'Rename bank' })).toBeTruthy()
  })

  it('does not send an unchanged or empty name', () => {
    const meta = metaOf(positions)
    const dialog = openDialog(meta)
    expect((within(dialog).getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('New bank name'), { target: { value: '   ' } })
    expect((within(dialog).getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(true)
    expect(meta.onRenameBank).not.toHaveBeenCalled()
  })
})

describe('row order while editing', () => {
  const input = (name: string) => screen.getByLabelText(`${name}: balance`) as HTMLInputElement

  /** The grid with a balance edit applied the way a save would: new items, same component. */
  function setup() {
    const meta = metaOf(POSITIONS)
    const props = { isPriced: () => false, notes: {}, rowErrors: {}, issues: new Map(), texts: {}, dirty: new Set<string>(), errors: {}, classTotals: new Map<string, string>(), onText: vi.fn(), onPasteReject: vi.fn(), onCommit: vi.fn(), onRemove: vi.fn(), previous: new Map<number, Item>(), meta }
    const view = render(<BalancesGrid {...props} items={ROWS} />)
    const saveAs = (id: number, value: string) => view.rerender(<BalancesGrid {...props} items={ROWS.map((r) => (r.id === id ? { ...r, value_ccy: value, value_base: value } : r))} />)
    return { saveAs }
  }

  it('keeps the order and the focus after a save until the focus leaves the grid', () => {
    const { saveAs } = setup()
    fireEvent.click(sortButton('Balance')) // Alpha 1000, Zeta 500, Delta 10.25, Beta 9.5, Gamma -3
    expect(order()).toEqual(['Alpha', 'Zeta', 'Delta', 'Beta', 'Gamma'])
    input('Gamma').focus()
    saveAs(4, '5000.0000') // would now be first
    expect(order()).toEqual(['Alpha', 'Zeta', 'Delta', 'Beta', 'Gamma'])
    expect(document.activeElement).toBe(input('Gamma'))
    expect(input('Gamma').hasAttribute('data-changed')).toBe(false) // (no last week here: nothing marked)
    act(() => input('Gamma').blur())
    expect(order()).toEqual(['Gamma', 'Alpha', 'Zeta', 'Delta', 'Beta'])
  })

  it('does not release while the focus moves between cells of the grid, and a header click re-sorts at once', () => {
    const { saveAs } = setup()
    fireEvent.click(sortButton('Balance'))
    input('Gamma').focus()
    saveAs(4, '5000.0000')
    input('Beta').focus() // still inside
    expect(order()).toEqual(['Alpha', 'Zeta', 'Delta', 'Beta', 'Gamma'])
    fireEvent.click(sortButton('Balance')) // ascending now, with fresh values
    expect(order()).toEqual(['Beta', 'Delta', 'Zeta', 'Alpha', 'Gamma']) // 9.5, 10.25, 500, 1000, 5000
  })
})

describe('security rows in the grid', () => {
  const previous = new Map<number, Item>([[1, item(1, 'Stock', 'share', { qty: '10', price: '4.0000', value_ccy: '40.0000', value_base: '40.0000', ccy: 'USD' })]])
  const stock = (id: number, name: string, extra: Partial<Item> = {}) => item(id, name, 'share', { qty: '10', price: '5.0000', value_ccy: '50.0000', value_base: '4000.0000', ccy: 'USD', ...extra })
  const rowText = (name: string) => screen.getByLabelText(`${name}: price`).closest('tr')!.textContent!

  it('has no second change line under Value, only the last-week line', () => {
    renderGrid({ items: [stock(1, 'Stock')], previous })
    expect(rowText('Stock')).not.toContain('+$10.00 · +25.0%')
    expect(rowText('Stock')).toContain('+$10.00+25.0%')
    expect(rowText('Stock')).toContain('was $40')
  })

  it("shows last week's price under the price, not when last week's row was in another currency", () => {
    renderGrid({ items: [stock(1, 'Stock')], previous })
    const row = within(screen.getByLabelText('Stock: price').closest('tr')!)
    expect(row.getByTestId('last-price-line').textContent).toBe('was 4')
    cleanup()
    renderGrid({ items: [stock(1, 'Stock')], previous: new Map([[1, { ...previous.get(1)!, price: '1234.56789012' }]]) })
    expect(screen.getByTestId('last-price-line').textContent).toBe('was 1,234.57')
    cleanup()
    renderGrid({ items: [stock(1, 'Stock', { ccy: 'EUR' })], previous })
    expect(screen.queryByTestId('last-price-line')).toBeNull()
  })

  it('a mixed section keeps Change and puts last week under the balance input of balance rows', () => {
    const mixedItems = [balance(1, 'Cash1', '70.0000'), item(2, 'Priced', 'bank_cash', { qty: '2', price: '5.0000', value_ccy: '10.0000', value_base: '10.0000' })]
    const prev = new Map<number, Item>([[1, balance(1, 'Cash1', '50.0000')]])
    renderGrid({ items: mixedItems, previous: prev, isPriced: (i) => i.position_name === 'Priced' })
    expect(screen.getByRole('columnheader', { name: 'Change' })).toBeTruthy()
    expect(screen.queryByRole('columnheader', { name: 'Last week' })).toBeNull()
    const cash = within(screen.getByLabelText('Cash1: balance').closest('tr')!)
    expect(cash.getByTestId('last-week-line').textContent).toBe('was ₽50')
    expect(cash.getAllByRole('cell').at(-5)!.textContent).toBe('+₽20.00+40.0%')
  })

  it('cuts a long ticker to one line with the full ticker on hover', () => {
    const positions = [position(1, 'Stock', { asset_class: 'share', instrument_id: 1 })]
    renderGrid({ items: [stock(1, 'Stock')], meta: metaOf(positions, [instrument(1, 'A-VERY-LONG-TICKER-0329')]) })
    const opener = screen.getByRole('button', { name: /Edit ticker of/ })
    expect(opener.getAttribute('title')).toContain('A-VERY-LONG-TICKER-0329')
    expect(opener.querySelector('span')!.className).toContain('truncate')
  })

  it('titles the value columns with how they compare', () => {
    renderGrid({ items: ROWS })
    expect(header('Balance').getAttribute('title')).toBe("Compared in the row's currency")
    expect(header('Change').getAttribute('title')).toBe('Compared in RUB')
    expect(header('In RUB').getAttribute('title')).toBe('Compared in RUB')
  })
})

describe('Use existing only for the same class', () => {
  it('offers nothing for an instrument of another asset class with the same ticker and currency', async () => {
    const items = [item(1, 'Mine', 'share', { qty: '3', price: '2.0000', value_ccy: '6.0000', value_base: '6.0000' })]
    const positions = [position(1, 'Mine', { asset_class: 'share', instrument_id: 1 })]
    const meta = metaOf(positions, [instrument(1, 'AAA'), instrument(2, 'BBB', { asset_class: 'bond' })], { onTicker: vi.fn(async () => 'Instrument or position already exists') })
    renderGrid({ items, meta })
    fireEvent.click(screen.getByRole('button', { name: 'Edit ticker of AAA Inc' }))
    const input = screen.getByLabelText('AAA Inc: ticker')
    fireEvent.change(input, { target: { value: 'BBB' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('Instrument or position already exists')
    expect(screen.queryByRole('button', { name: /Use existing/ })).toBeNull()
  })
})

describe('price links follow the current source', () => {
  it('stays plain text when the instrument has moved to another source since the price was stored', () => {
    const items = [item(1, 'Moved', 'share', { qty: '1', price: '2.0000', value_ccy: '2.0000', value_base: '2.0000', price_origin: 'moex', price_date: '2026-11-20' })]
    const positions = [position(1, 'Moved', { asset_class: 'share', instrument_id: 1 })]
    renderGrid({ items, meta: metaOf(positions, [instrument(1, 'MOVED', { price_source: 'yahoo', external_id: 'MV' })]) })
    expect(screen.getByLabelText('Moved: price').closest('td')!.querySelector('a')).toBeNull()
  })
})

describe('Rename bank spelling', () => {
  it('reuses the spelling of another known bank that matches in any letter case', async () => {
    const positions = [position(1, 'Card', { institution: 'Old Bank' }), position(2, 'Other', { institution: 'Big Bank' })]
    const meta = metaOf(positions)
    renderGrid({ items: [balance(1, 'Card', '5.0000'), balance(2, 'Other', '1.0000')], meta })
    fireEvent.change(screen.getByLabelText('Card: bank'), { target: { value: '__rename_bank__' } })
    const dialog = screen.getByRole('dialog', { name: 'Rename bank' })
    fireEvent.change(within(dialog).getByLabelText('New bank name'), { target: { value: 'big BANK' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(meta.onRenameBank).toHaveBeenCalledWith('Old Bank', 'Big Bank'))
  })
})
