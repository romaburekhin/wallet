import { describe, expect, it } from 'vitest'
import { investAreaSeries, investHero, investInDisplay } from '@/lib/heroSeries'

const point = (date: string, value: string) => ({ date, value })

describe('investHero', () => {
  const series = [point('2026-01-31', '1000.00'), point('2026-03-31', '1100.00'), point('2026-10-14', '1500.00'), point('2026-10-21', '1600.00'), point('2026-11-14', '1800.00')]

  it('takes the newest point as the value and the net-worth baselines for the deltas', () => {
    const hero = investHero(series)!
    expect(hero).toMatchObject({ value: '1800.00', date: '2026-11-14' })
    // Week: the point before. Month: newest on or before 2026-10-14. YTD: newest on or before 2025-12-31 (none here).
    expect(hero.deltas).toEqual([
      { label: 'Week', previous: '1600.00', date: '2026-10-21' },
      { label: 'Month', previous: '1500.00', date: '2026-10-14' },
      { label: 'YTD', previous: undefined, date: undefined },
    ])
  })

  it('does not depend on the order of the points', () => {
    expect(investHero([...series].reverse())).toEqual(investHero(series))
  })

  it('keeps a row without a baseline for a series that does not reach back, and has no hero without points', () => {
    const young = investHero([point('2026-11-14', '1800.00')])!
    expect(young.deltas.map((d) => d.previous)).toEqual([undefined, undefined, undefined])
    expect(investHero([])).toBeUndefined()
  })

  it('uses a point from last year as the YTD baseline', () => {
    const hero = investHero([point('2025-12-30', '900.00'), ...series])!
    expect(hero.deltas[2]).toEqual({ label: 'YTD', previous: '900.00', date: '2025-12-30' })
  })

  it('ignores a point dated after the latest final week when fed through investInDisplay', () => {
    const shown = investInDisplay(
      [
        { date: '2026-11-14', value_base: '1800.0000', source: 'snapshot' },
        { date: '2026-11-30', value_base: '9999.0000', source: 'manual' },
      ],
      (v) => v,
      () => true,
      '2026-11-14',
    ).shown
    expect(investHero(shown)!.date).toBe('2026-11-14')
  })
})

describe('investAreaSeries', () => {
  it('gives plot numbers, oldest first', () => {
    expect(investAreaSeries([point('2026-02-01', '20.50'), point('2026-01-01', '10.25')])).toEqual([
      { date: '2026-01-01', value: 10.25 },
      { date: '2026-02-01', value: 20.5 },
    ])
  })
})

describe('investHero when the newest point has no rate', () => {
  it('shows the newest point that has one, with its baselines', () => {
    const points = [
      { date: '2026-10-14', value_base: '1500.0000', source: 'snapshot' as const },
      { date: '2026-10-21', value_base: '1600.0000', source: 'snapshot' as const },
      { date: '2026-11-14', value_base: '1800.0000', source: 'snapshot' as const },
    ]
    const { shown, missing } = investInDisplay(points, (v) => v, (d) => d !== '2026-11-14', '2026-11-14')
    expect(missing).toBe(1)
    const hero = investHero(shown)!
    expect(hero).toMatchObject({ date: '2026-10-21', value: '1600.0000' })
    expect(hero.deltas[0]).toMatchObject({ label: 'Week', date: '2026-10-14' })
  })
})
