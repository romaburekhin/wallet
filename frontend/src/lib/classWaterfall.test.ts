import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PeriodCell, PeriodRow } from '@/lib/classPeriods'
import { waterfall } from '@/lib/classWaterfall'
import { loadClassPeriod, loadClassView, saveClassPeriod, saveClassView } from '@/lib/classView'
import { investPeriodDates, investPeriods } from '@/lib/investPeriods'
import { FIXTURE } from '@/test/investFixtures'

const v = (delta: string, percent?: string): PeriodCell => ({ kind: 'value', delta, percent })
const none: PeriodCell = { kind: 'none' }
const netted: PeriodCell = { kind: 'netted' }
const row = (key: string, value: string, week: PeriodCell, extra: Partial<PeriodRow> = {}): PeriodRow => ({
  key,
  label: key[0].toUpperCase() + key.slice(1),
  value,
  cells: { week, month: none, m3: none, m6: none, ytd: none },
  ...extra,
})

describe('waterfall', () => {
  const rows = [
    row('bond', '500', v('50.50')),
    row('crypto', '100', v('-30')),
    row('share', '300', v('120')),
    row('cash', '80', v('-5')),
    row('net', '980', v('135.50', '16.0'), { isTotal: true }),
  ]

  it('puts gains first, largest first, then losses, largest loss first, with the running total around each', () => {
    const w = waterfall(rows, 'week')!
    expect(w.steps.map((s) => s.key)).toEqual(['share', 'bond', 'crypto', 'cash'])
    expect(w.steps.map((s) => [s.from, s.to])).toEqual([[0, 120], [120, 170.5], [170.5, 140.5], [140.5, 135.5]])
    expect(w.steps.map((s) => s.delta)).toEqual(['120', '50.50', '-30', '-5'])
    expect(w.steps.at(-1)!.to).toBe(135.5)
  })

  it('has the start as the end minus the change, as decimal strings, and the total change and percent', () => {
    const w = waterfall(rows, 'week')!
    expect(w).toMatchObject({ end: '980', delta: '135.50', percent: '16.0', start: '844.50' })
  })

  it('adds no remainder when the classes add up to the total', () => {
    expect(waterfall(rows, 'week')!.steps.some((s) => s.key === 'other')).toBe(false)
  })

  it('shows a Not comparable remainder for a netted class and a class with no baseline', () => {
    const w = waterfall(
      [row('bond', '500', v('50')), row('receivable', '300', netted), row('liability', '-100', none), row('net', '700', v('90'), { isTotal: true })],
      'week',
    )!
    expect(w.steps.map((s) => [s.key, s.label, s.delta])).toEqual([['bond', 'Bond', '50'], ['other', 'Not comparable', '40']])
    expect(w.steps.at(-1)!.to).toBe(90)
  })

  it('puts a negative remainder with the losses', () => {
    const w = waterfall([row('bond', '500', v('50')), row('cash', '10', v('20')), row('net', '510', v('50'), { isTotal: true })], 'week')!
    expect(w.steps.map((s) => [s.key, s.delta])).toEqual([['bond', '50'], ['cash', '20'], ['other', '-20']])
  })

  it('drops steps that round to zero and a remainder that rounds to zero', () => {
    const w = waterfall([row('bond', '500', v('50')), row('cash', '10', v('0.0000')), row('fund', '5', v('3')), row('net', '510', v('53'), { isTotal: true })], 'week')!
    expect(w.steps.map((s) => s.key)).toEqual(['bond', 'fund'])
    const tiny = waterfall([row('bond', '500', v('50')), row('net', '500', v('50.3'), { isTotal: true })], 'week')!
    expect(tiny.steps.map((s) => s.key)).toEqual(['bond']) // 0.3 rounds to zero
  })

  it('sums with decimal math, not floats: an exact remainder string', () => {
    // 1.1 + 2.2 is 3.3000000000000003 in floats.
    const exact = waterfall([row('a', '1', v('1.1')), row('b', '1', v('2.2')), row('net', '100', v('3.30'), { isTotal: true })], 'week')!
    expect(exact.steps.some((s) => s.key === 'other')).toBe(false)
    const rest = waterfall([row('a', '1', v('1.1')), row('b', '1', v('2.2')), row('net', '100', v('100.30'), { isTotal: true })], 'week')!
    expect(rest.steps.map((s) => [s.key, s.label, s.delta]).find((x) => x[0] === 'other')).toEqual(['other', 'Not comparable', '97.00'])
  })

  it('keeps the bars adding up to the net change: changes too small to show fall into the remainder', () => {
    const w = waterfall([row('a', '1', v('0.1')), row('b', '1', v('0.2')), row('net', '100', v('100.30'), { isTotal: true })], 'week')!
    expect(w.steps.map((s) => [s.key, s.label, s.delta])).toEqual([['other', 'Not comparable', '100.30']])
  })

  it('shows a shrinking liability (-100 to -50) as a gain', () => {
    const w = waterfall([row('bond', '500', v('10')), row('liability', '-50', v('50')), row('net', '450', v('60'), { isTotal: true })], 'week')!
    expect(w.steps.map((s) => [s.key, s.delta])).toEqual([['liability', '50'], ['bond', '10']])
  })

  it('has one Not comparable step equal to the total when every class is netted or has no baseline', () => {
    const w = waterfall([row('receivable', '5', netted), row('liability', '-1', none), row('net', '104', v('40'), { isTotal: true })], 'week')!
    expect(w.steps.map((s) => [s.key, s.label, s.delta])).toEqual([['other', 'Not comparable', '40']])
    expect(w.steps[0]).toMatchObject({ from: 0, to: 40 })
  })

  it('goes down for a negative net change and keeps the steps adding up to it', () => {
    const w = waterfall([row('bond', '5', v('-30')), row('cash', '5', v('10')), row('net', '80', v('-20'), { isTotal: true })], 'week')!
    expect(w).toMatchObject({ delta: '-20', start: '100', end: '80' })
    expect(w.steps.at(-1)!.to).toBe(-20)
  })

  it('is undefined when the total has no baseline for the period', () => {
    expect(waterfall(rows, 'month')).toBeUndefined()
    expect(waterfall([row('bond', '5', v('1')), row('net', '5', netted, { isTotal: true })], 'week')).toBeUndefined()
    expect(waterfall([], 'week')).toBeUndefined()
  })

  it('works on the Invest rows: the assets under a class are ignored and the total row is invest', () => {
    const invest = investPeriods(FIXTURE, (x) => x)
    const w = waterfall(invest, 'week')!
    const classes = invest.filter((r) => r.key !== 'invest')
    expect(invest.at(-1)!.key).toBe('invest')
    expect(w.steps.map((s) => s.key).sort()).toEqual(classes.filter((r) => r.cells.week.kind === 'value').map((r) => r.key).sort())
    expect(w.steps.every((s) => !s.key.includes(':'))).toBe(true)
    expect(w.end).toBe(invest.at(-1)!.value)
  })
})

describe('investPeriodDates', () => {
  it('gives the newest position-level week and the baselines of the same weeks the table uses', () => {
    const d = investPeriodDates(FIXTURE)!
    const weeks = FIXTURE.weeks.map((w) => w.date).sort()
    expect(d.latestDate).toBe(weeks.at(-1))
    expect(d.baselines.week).toBe(weeks.at(-2))
    expect(d.baselines.ytd).toBeUndefined()
  })

  it('is undefined without weeks', () => {
    expect(investPeriodDates({ ...FIXTURE, weeks: [] })).toBeUndefined()
  })
})

describe('class view storage', () => {
  beforeEach(() => window.localStorage.clear())

  it('defaults to the chart and Week', () => {
    expect(loadClassView('invest')).toBe('chart')
    expect(loadClassPeriod('invest')).toBe('week')
  })

  it('remembers each card on its own', () => {
    saveClassView('invest', 'table')
    saveClassPeriod('net-worth', 'ytd')
    expect(window.localStorage.getItem('wallet.dashboard.classView.invest')).toBe('table')
    expect(window.localStorage.getItem('wallet.dashboard.classPeriod.net-worth')).toBe('ytd')
    expect(loadClassView('invest')).toBe('table')
    expect(loadClassView('net-worth')).toBe('chart')
    expect(loadClassPeriod('net-worth')).toBe('ytd')
    expect(loadClassPeriod('invest')).toBe('week')
  })

  it('falls back to the defaults on garbage', () => {
    window.localStorage.setItem('wallet.dashboard.classView.invest', 'pie')
    window.localStorage.setItem('wallet.dashboard.classPeriod.invest', '{"x":1}')
    expect(loadClassView('invest')).toBe('chart')
    expect(loadClassPeriod('invest')).toBe('week')
  })

  it('survives blocked storage', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(loadClassView('invest')).toBe('chart')
    expect(loadClassPeriod('invest')).toBe('week')
    expect(() => saveClassView('invest', 'table')).not.toThrow()
    expect(() => saveClassPeriod('invest', 'm3')).not.toThrow()
    spy.mockRestore()
    set.mockRestore()
  })
})
