import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { changeInBase, changeOf, compareRows, type SortRow } from '@/features/checkin/gridSort'
import { currencyBreakdown } from './breakdowns'
import { changeRows } from './changes'
import { expectedCcy, owedBase, parseReturnPct } from './returnPct'

type Item = components['schemas']['SnapshotItemRead']

/** A dollar loan at 90 RUB: value_base is what the server would send for the share. */
const loan = (id: number, value_ccy: string, return_pct: number, value_base: string): Item => ({
  id,
  position_id: id,
  position_name: `Loan ${id}`,
  asset_class: 'receivable',
  qty: null,
  price: null,
  ccy: 'USD',
  fx_rate: '90.00000000',
  value_ccy,
  value_base,
  return_pct,
  in_invest_portfolio: false,
  price_origin: null,
  price_date: null,
})

describe('return share', () => {
  it('reads empty as 100 and accepts whole numbers 0 to 100 only', () => {
    expect(['', ' 0 ', '55', '100'].map(parseReturnPct)).toEqual([100, 0, 55, 100])
    expect(['101', '-1', '1.5', '1e1', 'x'].map(parseReturnPct)).toEqual([null, null, null, null, null])
  })

  it('keeps exact decimals for the amounts beside the server ones', () => {
    expect(owedBase(loan(1, '100.0050', 0, '0'))).toBe('9000.45')
    expect(expectedCcy(loan(1, '100.0100', 33, '0'))).toBe('33.003300')
  })

  it.each([
    [0, '0.00', '$10'],
    [50, '4500.00', '$60'],
    [100, '9000.00', '$110'],
  ])('at %i%% the currency note matches the RUB value', (pct, base, note) => {
    const detail = { items: [loan(1, '100.0000', pct, base), { ...loan(2, '10.0000', 100, '900.00'), asset_class: 'cash' as const }], totals: { net_worth_base: '0' } }
    const usd = currencyBreakdown(detail as unknown as components['schemas']['SnapshotDetail']).assets[0]
    expect(usd.note).toBe(note)
  })

  it('orders Change by the amount owed at a share of 0, without dividing by zero', () => {
    const before = loan(1, '100.0000', 0, '0.0000')
    const up = loan(1, '150.0000', 0, '0.0000')
    const change = changeOf(up, before, true)
    expect(change).toMatchObject({ kind: 'delta', delta: '50.0000', percent: '50.0' })
    const rub = changeInBase(up, '50.0000')
    expect(rub).toBe('4500.000000000000')
    const row = (id: number, delta: string): SortRow => ({ id, name: '', counterparty: '', ticker: '', matures: null, bank: '', ccy: 'USD', balance: null, return: '0', qty: null, price: null, value: null, last: null, change: delta, rub: '0' })
    expect([row(1, rub), row(2, changeInBase(up, '-1'))].sort((a, b) => compareRows(a, b, { key: 'change', dir: 'desc' })).map((r) => r.id)).toEqual([1, 2])
  })

  it('sorts Return % as a number', () => {
    const row = (id: number, share: string): SortRow => ({ id, name: '', counterparty: '', ticker: '', matures: null, bank: '', ccy: 'RUB', balance: null, return: share, qty: null, price: null, value: null, last: null, change: null, rub: null })
    const sorted = [row(1, '9'), row(2, '100'), row(3, '0')].sort((a, b) => compareRows(a, b, { key: 'return', dir: 'asc' }))
    expect(sorted.map((r) => r.id)).toEqual([3, 1, 2])
  })

  it('compares weeks in RUB on the expected amounts, with no percent from a zero week', () => {
    expect(changeRows([loan(1, '100.0000', 50, '4500.00')], [loan(1, '100.0000', 0, '0.0000')], [])[0]).toMatchObject({ delta: '4500.0000', percent: null, isNew: false })
  })
})
