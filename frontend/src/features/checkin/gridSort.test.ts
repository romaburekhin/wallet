import { afterEach, describe, expect, it, vi } from 'vitest'
import type { components } from '@/api/schema'
import { DEFAULT_SORT, changeOf, changedFields, compareRows, loadSort, nextSort, saveSort, type SortRow } from './gridSort'

type Item = components['schemas']['SnapshotItemRead']

afterEach(() => {
  window.localStorage.clear()
  vi.restoreAllMocks()
})

const row = (id: number, extra: Partial<SortRow> = {}): SortRow => ({
  id,
  name: `Row ${id}`,
  counterparty: '',
  ticker: '',
  matures: null,
  bank: '',
  ccy: 'RUB',
  balance: null,
  return: null,
  qty: null,
  price: null,
  value: null,
  last: null,
  change: null,
  rub: null,
  ...extra,
})

const item = (extra: Partial<Item>): Item => ({
  id: 1,
  position_id: 1,
  position_name: 'X',
  asset_class: 'bank_cash',
  qty: null,
  price: null,
  ccy: 'RUB',
  fx_rate: '1.00000000',
  value_ccy: '100.0000',
  value_base: '100.0000',
  return_pct: 100,
  in_invest_portfolio: false,
  price_origin: null,
  price_date: null,
  ...extra,
})

describe('sort state', () => {
  it('defaults to bank ascending', () => {
    expect(DEFAULT_SORT).toEqual({ key: 'bank', dir: 'asc' })
    expect(loadSort('cash')).toEqual(DEFAULT_SORT)
    expect(loadSort(undefined)).toEqual(DEFAULT_SORT)
  })

  it('toggles the same column; another column starts ascending for text and descending for numbers', () => {
    expect(nextSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(nextSort({ key: 'name', dir: 'desc' }, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextSort({ key: 'name', dir: 'desc' }, 'bank')).toEqual({ key: 'bank', dir: 'asc' })
    expect(nextSort({ key: 'name', dir: 'asc' }, 'rub')).toEqual({ key: 'rub', dir: 'desc' })
    expect(nextSort({ key: 'rub', dir: 'desc' }, 'rub')).toEqual({ key: 'rub', dir: 'asc' })
  })

  it('saves and loads per block id', () => {
    saveSort('cash', { key: 'rub', dir: 'desc' })
    expect(loadSort('cash')).toEqual({ key: 'rub', dir: 'desc' })
    expect(loadSort('shares')).toEqual(DEFAULT_SORT)
  })

  it('does not throw when storage fails', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    expect(() => saveSort('cash', DEFAULT_SORT)).not.toThrow()
  })
})

describe('compareRows', () => {
  it('compares money as exact decimals', () => {
    const a = row(1, { rub: '9.5' })
    const b = row(2, { rub: '10.25' })
    const c = row(3, { rub: '9.50000000000000001' }) // beyond float precision
    expect(compareRows(a, b, { key: 'rub', dir: 'asc' })).toBeLessThan(0)
    expect(compareRows(a, c, { key: 'rub', dir: 'asc' })).toBeLessThan(0)
    expect(compareRows(a, b, { key: 'rub', dir: 'desc' })).toBeGreaterThan(0)
  })

  it('puts rows without a value last in both directions', () => {
    const has = row(1, { change: '5' })
    const none = row(2, { change: null })
    expect(compareRows(has, none, { key: 'change', dir: 'asc' })).toBeLessThan(0)
    expect(compareRows(has, none, { key: 'change', dir: 'desc' })).toBeLessThan(0)
  })

  it('compares maturity dates, rows without one last', () => {
    const near = row(1, { matures: '2027-01-05' })
    const far = row(2, { matures: '2028-06-15' })
    const none = row(3, { matures: null })
    expect([none, far, near].sort((x, y) => compareRows(x, y, { key: 'matures', dir: 'asc' })).map((r) => r.id)).toEqual([1, 2, 3])
    expect([none, near, far].sort((x, y) => compareRows(x, y, { key: 'matures', dir: 'desc' })).map((r) => r.id)).toEqual([2, 1, 3])
  })

  it('breaks ties by bank then name', () => {
    const a = row(1, { bank: 'B', name: 'Zed', ccy: 'USD' })
    const b = row(2, { bank: 'A', name: 'Yan', ccy: 'USD' })
    const c = row(3, { bank: 'A', name: 'Abe', ccy: 'USD' })
    expect([a, b, c].sort((x, y) => compareRows(x, y, { key: 'ccy', dir: 'desc' })).map((r) => r.id)).toEqual([3, 2, 1])
  })
})

describe('changeOf and changedFields', () => {
  it('subtracts last week from this week exactly, with a percent of last week', () => {
    expect(changeOf(item({ value_ccy: '0.3000' }), item({ value_ccy: '0.1000' }), true)).toEqual({ kind: 'delta', delta: '0.2000', percent: '200.0' })
    expect(changeOf(item({ value_ccy: '-4000' }), item({ value_ccy: '-5000' }), true)).toEqual({ kind: 'delta', delta: '1000', percent: '20.0' })
  })

  it('has no percent when last week was zero or nothing changed', () => {
    expect(changeOf(item({ value_ccy: '5' }), item({ value_ccy: '0.0000' }), true)).toEqual({ kind: 'delta', delta: '5.0000', percent: null })
    expect(changeOf(item({ value_ccy: '5' }), item({ value_ccy: '5.0000' }), true)).toMatchObject({ kind: 'delta', percent: null })
  })

  it('is new without a last row, and none without any last week or after a currency change', () => {
    expect(changeOf(item({}), undefined, true)).toEqual({ kind: 'new' })
    expect(changeOf(item({}), undefined, false)).toEqual({ kind: 'none' })
    expect(changeOf(item({ ccy: 'USD' }), item({}), true)).toEqual({ kind: 'none' })
  })

  it('lists the changed fields', () => {
    const now = item({ qty: '2', price: '5', value_ccy: '10' })
    expect([...changedFields(now, item({ qty: '2.0000', price: '4', value_ccy: '8' }), true)].sort()).toEqual(['price', 'value'])
    expect([...changedFields(now, undefined, true)].sort()).toEqual(['price', 'qty', 'value'])
    expect(changedFields(now, undefined, false).size).toBe(0)
  })
})
