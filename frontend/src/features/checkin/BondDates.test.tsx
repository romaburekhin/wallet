import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { components } from '@/api/schema'
import { readInstrument } from '@/api/mocks/bondDates'
import { moscowToday } from '@/lib/dates'
import { BalancesGrid, type GridMeta } from './BalancesGrid'
import { nextSort } from './gridSort'

type Item = components['schemas']['SnapshotItemRead']
type Instrument = components['schemas']['InstrumentRead']
type Position = components['schemas']['PositionRead']

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-28T12:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.localStorage.clear()
})

function bond(id: number, extra: Partial<Instrument>): Instrument {
  const stored: Instrument = { id, asset_class: 'bond', ticker: `B${id}`, isin: null, name: `Bond ${id}`, ccy: 'RUB', price_source: 'manual', dates_manual: false, ...extra }
  return readInstrument(stored, '2026-12-28')
}

const BONDS = [
  bond(1, { put_date: '2027-03-17', maturity_date: '2034-03-07' }),
  bond(2, { call_date: '2028-06-15', maturity_date: '2031-06-15' }),
  bond(3, { maturity_date: '2027-01-05' }),
  bond(4, { maturity_date: '2025-11-20' }),
  bond(5, {}),
]

function renderGrid() {
  const items: Item[] = BONDS.map((b) => ({
    id: b.id,
    position_id: b.id,
    position_name: b.name,
    asset_class: 'bond',
    qty: '1.00000000',
    price: '1000.0000',
    ccy: 'RUB',
    fx_rate: '1.00000000',
    value_ccy: '1000.0000',
    value_base: '1000.0000',
    return_pct: 100,
    in_invest_portfolio: true,
    price_origin: null,
    price_date: null,
  }))
  const positions = BONDS.map((b): [number, Position] => [
    b.id,
    { id: b.id, name: b.name, asset_class: 'bond', ccy: 'RUB', institution: null, instrument_id: b.id, counterparty: null, in_invest_portfolio: true, comment: null, is_active: true, return_pct: 100, created_at: '2026-01-01T00:00:00Z' },
  ])
  const meta: GridMeta = {
    positions: new Map(positions),
    instruments: new Map(BONDS.map((b) => [b.id, b])),
    banks: [],
    currencies: ['RUB'],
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
  }
  render(
    <BalancesGrid items={items} meta={meta} sortId="bonds-test" isPriced={() => true} notes={{}} rowErrors={{}} issues={new Map()} texts={{}} dirty={new Set()} errors={{}} classTotals={new Map()} onText={vi.fn()} onPasteReject={vi.fn()} onCommit={vi.fn()} onRemove={vi.fn()} />,
  )
}

/** The Matures cell of a bond's row. */
function matures(name: string) {
  const row = screen.getByRole('button', { name: `Rename ${name}` }).closest('tr')!
  return within(row).getAllByRole('cell')[2]
}
const shown = (name: string) => matures(name).querySelector('[aria-hidden]')!.textContent
const tooltip = (name: string) => matures(name).querySelector('[title]')?.getAttribute('title')
const spoken = (name: string) => matures(name).querySelector('.sr-only')!.textContent
const order = () => screen.getAllByRole('button', { name: /^Rename Bond/ }).map((b) => b.getAttribute('aria-label')!.replace('Rename Bond ', ''))

describe('the Matures column', () => {
  it('marks a put or a call in words and lists every known date', () => {
    renderGrid()
    expect(shown('Bond 1')).toBe('Mar 17, 2027put')
    expect(tooltip('Bond 1')).toBe('Put Mar 17, 2027 (you can sell it back to the issuer) · Maturity Mar 7, 2034')
    expect(spoken('Bond 1')).toBe(`Next: put Mar 17, 2027. ${tooltip('Bond 1')}`)
    expect(shown('Bond 2')).toBe('Jun 15, 2028call')
    expect(tooltip('Bond 2')).toBe('Call Jun 15, 2028 (the issuer can redeem early) · Maturity Jun 15, 2031')
    expect(shown('Bond 3')).toBe('Jan 5, 2027')
  })

  it('shows a redeemed bond as Matured and an undated one as a dash', () => {
    renderGrid()
    expect(shown('Bond 4')).toBe('Matured')
    expect(tooltip('Bond 4')).toBe('Maturity Nov 20, 2025')
    expect(shown('Bond 5')).toBe('—')
    expect(within(matures('Bond 5')).getByText('No date known')).toBeTruthy()
  })

  it('says a passed put or call is passed and speaks the next date first', () => {
    // Stored order would read the passed put before the maturity that is next.
    BONDS.push(bond(6, { put_date: '2025-03-17', call_date: '2026-12-28', maturity_date: '2034-03-07' }))
    BONDS.push(bond(7, { put_date: '2025-03-17', maturity_date: '2034-03-07' }))
    try {
      renderGrid()
      // Today is not passed yet.
      expect(tooltip('Bond 6')).toBe('Put Mar 17, 2025 (passed) · Call Dec 28, 2026 (the issuer can redeem early) · Maturity Mar 7, 2034')
      expect(spoken('Bond 7')).toBe('Next: maturity Mar 7, 2034. Put Mar 17, 2025 (passed) · Maturity Mar 7, 2034')
      expect(spoken('Bond 4')).toBe('Matured: maturity Nov 20, 2025. Maturity Nov 20, 2025')
    } finally {
      BONDS.splice(5)
    }
  })

  it('takes today from Moscow', () => {
    // 22:00 UTC on Dec 27 is already Dec 28 in Moscow.
    expect(moscowToday(new Date('2026-12-27T22:00:00Z'))).toBe('2026-12-28')
    expect(moscowToday(new Date('2026-12-27T20:00:00Z'))).toBe('2026-12-27')
  })

  it('sorts nearest first, keeps undated rows last both ways and remembers the sort', () => {
    renderGrid()
    expect(nextSort({ key: 'bank', dir: 'asc' }, 'matures')).toEqual({ key: 'matures', dir: 'asc' })
    fireEvent.click(screen.getByRole('button', { name: 'Matures' }))
    expect(order()).toEqual(['4', '3', '1', '2', '5'])
    fireEvent.click(screen.getByRole('button', { name: 'Matures' }))
    expect(order()).toEqual(['2', '1', '3', '4', '5'])
    cleanup()
    renderGrid()
    expect(order()).toEqual(['2', '1', '3', '4', '5'])
  })
})

describe('the Matures column of deposits', () => {
  // Today is 2026-12-28.
  const DEPOSITS: [name: string, date: string | null][] = [
    ['Later', '2027-06-15'],
    ['Over', '2026-12-27'],
    ['Open', null],
    ['Today', '2026-12-28'],
  ]

  function renderDeposits() {
    const items: Item[] = DEPOSITS.map(([name], i) => ({
      id: i + 1,
      position_id: i + 1,
      position_name: name,
      asset_class: 'deposit',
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
    }))
    const positions = DEPOSITS.map(([name, date], i): [number, Position] => [
      i + 1,
      { id: i + 1, name, asset_class: 'deposit', ccy: 'RUB', institution: null, instrument_id: null, counterparty: null, in_invest_portfolio: false, comment: null, maturity_date: date, is_active: true, return_pct: 100, created_at: '2026-01-01T00:00:00Z' },
    ])
    const noop = vi.fn(async () => null)
    const meta: GridMeta = {
      positions: new Map(positions),
      instruments: new Map(),
      banks: [],
      currencies: ['RUB'],
      onCurrency: vi.fn(),
      onBank: vi.fn(),
      onRenamePosition: noop,
      onRenameInstrument: noop,
      onTicker: noop,
      onRenameBank: noop,
      onUseExisting: noop,
      onInvest: vi.fn(),
      onEdit: vi.fn(),
      onUseAutoPrice: vi.fn(),
      priceBusy: false,
      investPending: new Map(),
    }
    render(
      <BalancesGrid items={items} meta={meta} sortId="deposits-test" isPriced={() => false} notes={{}} rowErrors={{}} issues={new Map()} texts={{}} dirty={new Set()} errors={{}} classTotals={new Map([['deposit', '4000.0000']])} onText={vi.fn()} onPasteReject={vi.fn()} onCommit={vi.fn()} onRemove={vi.fn()} />,
    )
  }

  const cell = (name: string) => within(screen.getByRole('button', { name: `Rename ${name}` }).closest('tr')!).getAllByRole('cell')[1]
  const shownDate = (name: string) => cell(name).querySelector('[aria-hidden]')!.textContent
  const rows = () => screen.getAllByRole('button', { name: /^Rename / }).map((b) => b.getAttribute('aria-label')!.replace('Rename ', ''))

  it('sits after Name', () => {
    renderDeposits()
    expect(screen.getAllByRole('columnheader').slice(0, 3).map((h) => h.textContent)).toEqual(['Name', 'Matures', 'Bank'])
  })

  it('shows a coming date, Matured for a past one and a dash without one', () => {
    renderDeposits()
    expect(shownDate('Later')).toBe('Jun 15, 2027')
    expect(shownDate('Today')).toBe('Dec 28, 2026')
    expect(shownDate('Over')).toBe('Matured')
    expect(cell('Over').querySelector('[title]')!.getAttribute('title')).toBe('Maturity Dec 27, 2026')
    expect(cell('Over').querySelector('.sr-only')!.textContent).toBe('Matured: maturity Dec 27, 2026')
    expect(shownDate('Open')).toBe('—')
    expect(within(cell('Open')).getByText('No date known')).toBeTruthy()
  })

  it('sorts by the date, undated rows last both ways', () => {
    renderDeposits()
    fireEvent.click(screen.getByRole('button', { name: 'Matures' }))
    expect(rows()).toEqual(['Over', 'Today', 'Later', 'Open'])
    fireEvent.click(screen.getByRole('button', { name: 'Matures' }))
    expect(rows()).toEqual(['Later', 'Today', 'Over', 'Open'])
  })

  it('keeps the section total over In RUB', () => {
    renderDeposits()
    const spans = (row: HTMLElement) => within(row).getAllByRole('cell').reduce((n, c) => n + (c as HTMLTableCellElement).colSpan, 0)
    const bar = screen.getByTestId('group-total-deposit').closest('tr')!
    expect(spans(bar)).toBe(screen.getAllByRole('columnheader').length)
  })

  it('moves down the balances with Enter', () => {
    renderDeposits()
    const balances = screen.getAllByRole('textbox', { name: /: balance$/ })
    balances[0].focus()
    fireEvent.keyDown(balances[0], { key: 'Enter' })
    expect(document.activeElement).toBe(balances[1])
  })
})

describe('the Matures column of a row reclassified during the draft', () => {
  // The draft row keeps its old class; the position already has the new one. Today is 2026-12-28.
  type Row = { name: string; cls: 'bond' | 'deposit'; now: 'bond' | 'deposit'; date: string | null }

  function renderRows(rows: Row[]) {
    const isBond = (i: number) => rows[i].now === 'bond'
    const items: Item[] = rows.map((r, i) => ({
      id: i + 1,
      position_id: i + 1,
      position_name: r.name,
      asset_class: r.cls,
      qty: r.cls === 'bond' ? '1.00000000' : null,
      price: r.cls === 'bond' ? '1000.0000' : null,
      ccy: 'RUB',
      fx_rate: '1.00000000',
      value_ccy: '1000.0000',
      value_base: '1000.0000',
      return_pct: 100,
      in_invest_portfolio: false,
      price_origin: null,
      price_date: null,
    }))
    const positions = rows.map((r, i): [number, Position] => [
      i + 1,
      { id: i + 1, name: r.name, asset_class: r.now, ccy: 'RUB', institution: null, instrument_id: isBond(i) ? i + 1 : null, counterparty: null, in_invest_portfolio: false, comment: null, maturity_date: isBond(i) ? null : r.date, is_active: true, return_pct: 100, created_at: '2026-01-01T00:00:00Z' },
    ])
    const instruments = rows.flatMap((r, i): [number, Instrument][] => (isBond(i) ? [[i + 1, bond(i + 1, { name: r.name, maturity_date: r.date })]] : []))
    const noop = vi.fn(async () => null)
    const meta: GridMeta = {
      positions: new Map(positions),
      instruments: new Map(instruments),
      banks: [],
      currencies: ['RUB'],
      onCurrency: vi.fn(),
      onBank: vi.fn(),
      onRenamePosition: noop,
      onRenameInstrument: noop,
      onTicker: noop,
      onRenameBank: noop,
      onUseExisting: noop,
      onInvest: vi.fn(),
      onEdit: vi.fn(),
      onUseAutoPrice: vi.fn(),
      priceBusy: false,
      investPending: new Map(),
    }
    render(
      <BalancesGrid items={items} meta={meta} sortId="reclassified-test" isPriced={(item) => isBond(item.position_id! - 1)} notes={{}} rowErrors={{}} issues={new Map()} texts={{}} dirty={new Set()} errors={{}} classTotals={new Map([[rows[0].cls, '2000.0000']])} onText={vi.fn()} onPasteReject={vi.fn()} onCommit={vi.fn()} onRemove={vi.fn()} />,
    )
  }

  const shownDate = (name: string) => {
    const row = screen.getByRole('button', { name: `Rename ${name}` }).closest('tr')!
    const column = screen.getAllByRole('columnheader').findIndex((h) => h.textContent === 'Matures')
    return within(row).getAllByRole('cell')[column].querySelector('[aria-hidden]')!.textContent
  }
  const rowNames = () => screen.getAllByRole('button', { name: /^Rename / }).map((b) => b.getAttribute('aria-label')!.replace('Rename ', ''))
  const barSpan = (cls: string) =>
    within(screen.getByTestId(`group-total-${cls}`).closest('tr')!)
      .getAllByRole('cell')
      .reduce((n, c) => n + (c as HTMLTableCellElement).colSpan, 0)

  it.each<{ title: string; cls: Row['cls']; rows: Row[] }>([
    {
      title: 'a bond row whose position is now a deposit',
      cls: 'bond',
      rows: [
        { name: 'Kept', cls: 'bond', now: 'bond', date: '2028-06-15' },
        { name: 'Moved', cls: 'bond', now: 'deposit', date: '2027-03-17' },
      ],
    },
    {
      title: 'a deposit row whose position is now a bond',
      cls: 'deposit',
      rows: [
        { name: 'Kept', cls: 'deposit', now: 'deposit', date: '2028-06-15' },
        { name: 'Moved', cls: 'deposit', now: 'bond', date: '2027-03-17' },
      ],
    },
  ])('shows and sorts by the current date of $title', ({ cls, rows }) => {
    renderRows(rows)
    expect(shownDate('Moved')).toBe('Mar 17, 2027')
    expect(shownDate('Kept')).toBe('Jun 15, 2028')
    fireEvent.click(screen.getByRole('button', { name: 'Matures' }))
    expect(rowNames()).toEqual(['Moved', 'Kept'])
    fireEvent.click(screen.getByRole('button', { name: 'Matures' }))
    expect(rowNames()).toEqual(['Kept', 'Moved'])
    expect(barSpan(cls)).toBe(screen.getAllByRole('columnheader').length)
  })
})
