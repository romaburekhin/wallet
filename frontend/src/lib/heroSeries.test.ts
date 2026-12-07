import { describe, expect, it } from 'vitest'
import { convertAt } from '@/lib/displayCurrency'
import { investInDisplay, mergeHeroSeries } from './heroSeries'

const point = (date: string, value_base: string) => ({ date, value_base, source: 'snapshot' as const })

describe('investInDisplay', () => {
  it('converts every point at the rate of its own date', () => {
    const rates = new Map([
      ['2026-01-10', { rate: '100.00000000', rateDate: '2026-01-10', approximate: false }],
      ['2026-02-10', { rate: '80.00000000', rateDate: '2026-02-10', approximate: false }],
    ])
    const out = investInDisplay(
      [point('2026-01-10', '1000000.0000'), point('2026-02-10', '1000000.0000')],
      (v, d) => convertAt(v, rates.get(d)!),
      (d) => rates.has(d),
      '2026-03-01',
    )
    expect(out.missing).toBe(0)
    expect(out.shown).toEqual([
      { date: '2026-01-10', value: '10000.00' },
      { date: '2026-02-10', value: '12500.00' },
    ])
  })

  it('leaves out a point without a rate and counts it, instead of treating the rate as 1', () => {
    const out = investInDisplay([point('2026-01-10', '500.0000'), point('2026-01-31', '600.0000')], (v) => v, (d) => d === '2026-01-10', '2026-03-01')
    expect(out.shown.map((p) => p.date)).toEqual(['2026-01-10'])
    expect(out.missing).toBe(1)
  })

  it('drops points after the latest final week first, without counting them as missing', () => {
    const out = investInDisplay([point('2026-01-10', '500.0000'), point('2026-03-31', '600.0000')], (v) => v, (d) => d === '2026-01-10', '2026-03-01')
    expect(out.shown.map((p) => p.date)).toEqual(['2026-01-10'])
    expect(out.missing).toBe(0)
  })
})

describe('mergeHeroSeries', () => {
  it('joins by date, oldest first, with null where a series has no point', () => {
    const merged = mergeHeroSeries(
      [
        { date: '2026-03-07', value: '9000000.00' },
        { date: '2026-02-28', value: '8000000.00' },
      ],
      [
        { date: '2026-03-07', value: '4000000.00' },
        { date: '2026-03-01', value: '3500000.00' }, // no net-worth point on this date
      ],
    )
    expect(merged).toEqual([
      { date: '2026-02-28', value: 8000000, invest: null },
      { date: '2026-03-01', value: null, invest: 3500000 },
      { date: '2026-03-07', value: 9000000, invest: 4000000 },
    ])
  })

  it('keeps the net-worth series alone when there is no invest series', () => {
    expect(mergeHeroSeries([{ date: '2026-03-07', value: '1.50' }], [])).toEqual([{ date: '2026-03-07', value: 1.5, invest: null }])
  })
})
