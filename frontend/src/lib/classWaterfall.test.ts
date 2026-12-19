import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PeriodCell, PeriodRow } from '@/lib/classPeriods'
import { assetSteps, waterfall } from '@/lib/classWaterfall'
import { loadClassPeriod, loadClassView, saveClassPeriod, saveClassView } from '@/lib/classView'
import { investPeriodDates, investPeriods } from '@/lib/investPeriods'
import type { InvestHistory } from '@/lib/investAssets'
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

describe('asset steps', () => {
  const asset = (key: string, label: string, week: PeriodCell, title?: string) => row(key, '1', week, { label, ...(title ? { title } : {}) })
  const share = (children: PeriodRow[], delta = '100') => row('share', '1000', v(delta), { children })
  const wf = (cls: PeriodRow, net = cls.cells.week) => waterfall([cls, row('net', '1000', net, { isTotal: true })], 'week')!
  const kids = (cls: PeriodRow, net?: PeriodCell) => wf(cls, net).steps[0].children ?? []

  it('chains the assets from the class start to the class end, gains first then losses', () => {
    const w = wf(share([asset('a', 'Oil Co', v('-20')), asset('b', 'Large Bank', v('90')), asset('c', 'Search Corp', v('30'))]))
    const [parent] = w.steps
    expect(parent.children!.map((c) => c.key)).toEqual(['b', 'c', 'a'])
    expect(parent.children!.map((c) => [c.from, c.to])).toEqual([[0, 90], [90, 120], [120, 100]])
    expect(parent.children![0].from).toBe(parent.from)
    expect(parent.children!.at(-1)!.to).toBe(parent.to)
  })

  it('starts at the class from when the class is not the first step', () => {
    const w = waterfall(
      [share([asset('a', 'Oil Co', v('40')), asset('b', 'Large Bank', v('20'))], '60'), row('bond', '1', v('200')), row('net', '1', v('260'), { isTotal: true })],
      'week',
    )!
    const cls = w.steps.find((s) => s.key === 'share')!
    expect(cls.from).toBe(200)
    expect(cls.children!.map((c) => [c.from, c.to])).toEqual([[200, 240], [240, 260]])
  })

  it('carries the asset label and title', () => {
    const [c] = kids(share([asset('a', 'Large Bank', v('100'), 'Large Bank Inc (LBNK)')]))
    expect(c).toMatchObject({ key: 'a', label: 'Large Bank', title: 'Large Bank Inc (LBNK)', delta: '100' })
  })

  it('collects moves that each round to zero into a Small changes step', () => {
    // Three 0.4 moves each round to zero, together they are 1.2.
    const c = kids(share([asset('a', 'Oil Co', v('99')), asset('b', 'Large Bank', v('0.4')), asset('c', 'Search Corp', v('0.4')), asset('d', 'Mid Cap', v('0.4'))], '100.2'))
    expect(c.map((x) => [x.key, x.label, x.delta])).toEqual([['a', 'Oil Co', '99'], ['share:other', 'Small changes', '1.2']])
    expect(c.at(-1)!.to).toBe(100.2)
  })

  it('puts a negative Small changes step with the losses', () => {
    const c = kids(share([asset('a', 'Oil Co', v('130')), asset('b', 'Search Corp', v('-10')), asset('c', 'Large Bank', v('-0.4')), asset('d', 'Mid Cap', v('-0.4')), asset('e', 'Low Cap', v('-0.4'))], '118.8'))
    expect(c.map((x) => [x.key, x.delta])).toEqual([['a', '130'], ['b', '-10'], ['share:other', '-1.2']])
  })

  it('adds no Small changes step when the assets add up', () => {
    const c = kids(share([asset('a', 'Oil Co', v('60')), asset('b', 'Large Bank', v('40'))]))
    expect(c.some((x) => x.key === 'share:other')).toBe(false)
    expect(c).toHaveLength(2)
  })

  it('drops a remainder that rounds to zero, and the chain still ends on the class end', () => {
    const w = wf(share([asset('a', 'Oil Co', v('99.9')), asset('b', 'Large Bank', v('0.0000')), asset('c', 'Search Corp', v('0.1'))]))
    const [parent] = w.steps
    expect(parent.children!.map((x) => x.key)).toEqual(['a'])
    expect(parent.children!.at(-1)!.to).toBe(parent.to)
    expect(parent.children!.at(-1)!.to).toBe(100) // the 0.1 left over is dropped, yet the last step lands on 100, not 99.9
  })

  it('keeps the Small changes amount exact where floats would not', () => {
    // As floats 1001.3 - 1000.1 is 1.1999999999999318.
    const c = kids(share([asset('a', 'Oil Co', v('1000.1')), asset('b', 'Large Bank', v('0.4')), asset('c', 'Search Corp', v('0.4')), asset('d', 'Mid Cap', v('0.4'))], '1001.3'))
    expect(c.find((x) => x.key === 'share:other')!.delta).toBe('1.2')
    expect(c.at(-1)!.to).toBe(1001.3)
    // And no step at all where floats would leave a rounding crumb.
    expect(kids(share([asset('a', 'Oil Co', v('100.1')), asset('b', 'Large Bank', v('200.2'))], '300.3')).map((x) => x.key)).toEqual(['b', 'a'])
  })

  it('chains a class that is negative overall with mixed moves', () => {
    const w = waterfall([row('bond', '1', v('300')), row('share', '1', v('-100'), { children: [asset('a', 'Oil Co', v('-150')), asset('b', 'Large Bank', v('50'))] }), row('net', '1', v('200'), { isTotal: true })], 'week')!
    const cls = w.steps.find((s) => s.key === 'share')!
    expect([cls.from, cls.to]).toEqual([300, 200])
    expect(cls.children!.map((c) => [c.key, c.from, c.to])).toEqual([['b', 300, 350], ['a', 350, 200]])
  })

  it('shows a bought and a sold asset as their own steps (real invest pipeline)', () => {
    // Week one holds a sold fund (1000) and a steady one (500); week two a bought fund (600) and the steady one.
    const history: InvestHistory = {
      assets: [
        { key: 'instrument:1', name: 'Sold Fund', ticker: null, asset_class: 'fund' },
        { key: 'instrument:2', name: 'Bought Fund', ticker: null, asset_class: 'fund' },
        { key: 'instrument:3', name: 'Steady Fund', ticker: null, asset_class: 'fund' },
      ],
      weeks: [
        { snapshot_id: 1, date: '2026-10-05', assets: [{ key: 'instrument:1', asset_class: 'fund', value_base: '1000.0000' }, { key: 'instrument:3', asset_class: 'fund', value_base: '500.0000' }] },
        { snapshot_id: 2, date: '2026-10-12', assets: [{ key: 'instrument:2', asset_class: 'fund', value_base: '600.0000' }, { key: 'instrument:3', asset_class: 'fund', value_base: '500.0000' }] },
      ],
    }
    const w = waterfall(investPeriods(history, (x) => x), 'week')!
    const fund = w.steps.find((s) => s.key === 'fund')!
    expect(fund.children!.map((c) => [c.label, Number(c.delta)])).toEqual([['Bought Fund', 600], ['Sold Fund', -1000]])
    expect(fund.children!.some((c) => c.key.endsWith(':other'))).toBe(false)
    expect([fund.children![0].from, fund.children!.at(-1)!.to]).toEqual([fund.from, fund.to])
  })

  it('gives no child steps for a class without assets, and none for the not comparable step', () => {
    const plain = waterfall([row('bond', '1', v('50')), row('net', '1', v('50'), { isTotal: true })], 'week')!
    expect(plain.steps[0].children).toBeUndefined()
    const parent = { key: 'share', label: 'Share', delta: '1', from: 0, to: 1 }
    expect(assetSteps(row('share', '1', v('1'), { children: [] }), 'week', parent)).toEqual([])
    expect(assetSteps(row('share', '1', v('1')), 'week', parent)).toEqual([])
    const w = waterfall([row('receivable', '1', netted, { children: [asset('a', 'Oil Co', v('5'))] }), row('net', '1', v('5'), { isTotal: true })], 'week')!
    expect(w.steps.map((s) => [s.key, s.children])).toEqual([['other', undefined]])
  })
})
