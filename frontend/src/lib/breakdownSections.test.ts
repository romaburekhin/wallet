import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { classBreakdown, currencyBreakdown } from './breakdowns'

type Detail = components['schemas']['SnapshotDetail']
type ItemRead = Detail['items'][number]

const item = (asset_class: string, ccy: string, value_ccy: string, value_base: string): ItemRead =>
  ({ id: 1, position_id: null, position_name: null, asset_class, qty: null, price: null, ccy, fx_rate: '1', value_ccy, value_base, return_pct: 100, reason: 'manual' }) as unknown as ItemRead

// RUB cash, RSD cash and an RSD liability, plus a CAD debit card overdraft (-200 CAD) next to 20 CAD of cash.
const ITEMS = [
  item('bank_cash', 'RUB', '1000000', '1000000'),
  item('liability', 'RUB', '-250000', '-250000'),
  item('cash', 'RSD', '4000', '3000'),
  item('liability', 'RSD', '-60000', '-45000'),
  item('bank_cash', 'CAD', '-200', '-12000'),
  item('cash', 'CAD', '20', '1200'),
]
const NO_LIABILITIES = ITEMS.filter((i) => i.asset_class !== 'liability')

function detail(items: ItemRead[]): Detail {
  const sum = (xs: string[]) => String(xs.reduce((a, v) => a + Number(v), 0))
  const classes = [...new Set(items.map((i) => i.asset_class))].map((c) => ({ asset_class: c, value_base: sum(items.filter((i) => i.asset_class === c).map((i) => i.value_base)) }))
  const ccys = [...new Set(items.map((i) => i.ccy))].map((c) => ({ ccy: c, value_ccy: sum(items.filter((i) => i.ccy === c).map((i) => i.value_ccy)), value_base: sum(items.filter((i) => i.ccy === c).map((i) => i.value_base)) }))
  const net = sum(items.map((i) => i.value_base))
  return { items, by_asset_class: classes, by_currency: ccys, totals: { assets_base: net, liabilities_base: '0', net_worth_base: net } } as unknown as Detail
}

describe('classBreakdown', () => {
  it('lists assets without liabilities, then a Liabilities row, and the net worth', () => {
    const b = classBreakdown(detail(ITEMS))
    expect(b.assets.map((a) => a.key)).toEqual(['bank_cash', 'cash'])
    expect(b.liabilities.map((l) => [l.label, l.value])).toEqual([['Liabilities', '-295000']])
    expect(b.netWorth).toBe('697200')
  })

  it('net worth is the assets plus the liabilities', () => {
    const b = classBreakdown(detail(ITEMS))
    expect(String([...b.assets, ...b.liabilities].reduce((a, r) => a + Number(r.value), 0))).toBe(b.netWorth)
  })

  it('has no liabilities section when there are none', () => {
    expect(classBreakdown(detail(NO_LIABILITIES)).liabilities).toEqual([])
  })

  it('converts rows and total with the given function', () => {
    const b = classBreakdown(detail(ITEMS), (v) => String(Number(v) / 2))
    expect(b.netWorth).toBe('348600')
    expect(b.liabilities[0].value).toBe('-147500')
  })
})

describe('currencyBreakdown', () => {
  const b = currencyBreakdown(detail(ITEMS))

  it('shows RSD assets as a positive bucket and its liability in the liabilities section', () => {
    const rsd = b.assets.find((a) => a.key === 'RSD')!
    expect(rsd.value).toBe('3000')
    expect(rsd.note).toContain('4,000')
    expect(rsd.overdrawn).toBeUndefined()
    expect(b.liabilities.map((l) => [l.key, l.value])).toEqual([
      ['RUB', '-250000'],
      ['RSD', '-45000'],
    ])
    expect(b.liabilities.find((l) => l.key === 'RSD')!.note).toContain('60,000')
  })

  it('keeps an overdrawn bank account in its currency assets: CAD nets to -180 CAD and is marked overdrawn', () => {
    const cad = b.assets.find((a) => a.key === 'CAD')!
    expect(cad.value).toBe('-10800')
    expect(cad.note).toContain('180')
    expect(cad.overdrawn).toBe(true)
    expect(b.liabilities.some((l) => l.key === 'CAD')).toBe(false)
  })

  it('net worth is the snapshot total and equals the sum of both sections', () => {
    expect(b.netWorth).toBe('697200')
    expect(String([...b.assets, ...b.liabilities].reduce((a, r) => a + Number(r.value), 0))).toBe(b.netWorth)
  })

  it('has no liabilities section when there are none', () => {
    expect(currencyBreakdown(detail(NO_LIABILITIES)).liabilities).toEqual([])
  })

  it('drops a currency whose assets are zero', () => {
    const b = currencyBreakdown(detail([...ITEMS, item('cash', 'USD', '0', '0')]))
    expect(b.assets.some((a) => a.key === 'USD')).toBe(false)
  })
})
