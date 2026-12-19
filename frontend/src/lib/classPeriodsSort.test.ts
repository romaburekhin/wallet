import { beforeEach, describe, expect, it } from 'vitest'
import type { PeriodCell, PeriodRow } from '@/lib/classPeriods'
import { loadPeriodSort, nextPeriodSort, savePeriodSort, sortPeriodRows } from './classPeriodsSort'

const v = (delta: string, percent?: string): PeriodCell => ({ kind: 'value', delta, percent })
const none: PeriodCell = { kind: 'none' }
const row = (key: string, value: string, week: PeriodCell, extra: Partial<PeriodRow> = {}): PeriodRow => ({
  key,
  label: key[0].toUpperCase() + key.slice(1),
  value,
  cells: { week, month: none, m3: none, m6: none, ytd: none },
  ...extra,
})

const ROWS: PeriodRow[] = [
  row('bonds', '300', v('10', '3.4')),
  row('crypto', '100', none),
  row('shares', '200', v('-5', '-2.4')),
  row('funds', '50', v('20', undefined)),
  row('net', '650', v('25', '4.0'), { isTotal: true }),
]
const keys = (rows: PeriodRow[]) => rows.map((r) => r.key)

beforeEach(() => window.localStorage.clear())

describe('nextPeriodSort', () => {
  it('numbers go biggest first, then smallest first, then back to the table order', () => {
    const first = nextPeriodSort(null, 'week')
    expect(first).toEqual({ key: 'week', dir: 'desc' })
    const second = nextPeriodSort(first, 'week')
    expect(second).toEqual({ key: 'week', dir: 'asc' })
    expect(nextPeriodSort(second, 'week')).toBeNull()
  })

  it('the label goes A to Z first, and another column starts over', () => {
    expect(nextPeriodSort(null, 'label')).toEqual({ key: 'label', dir: 'asc' })
    expect(nextPeriodSort({ key: 'label', dir: 'asc' }, 'label')).toEqual({ key: 'label', dir: 'desc' })
    expect(nextPeriodSort({ key: 'label', dir: 'asc' }, 'value')).toEqual({ key: 'value', dir: 'desc' })
  })
})

describe('sortPeriodRows', () => {
  it('keeps the table order without a sort', () => {
    expect(sortPeriodRows(ROWS, null)).toBe(ROWS)
  })

  it('sorts by a period amount as numbers, dashes last in both directions, the total stays at the bottom', () => {
    expect(keys(sortPeriodRows(ROWS, { key: 'week', dir: 'desc' }))).toEqual(['funds', 'bonds', 'shares', 'crypto', 'net'])
    expect(keys(sortPeriodRows(ROWS, { key: 'week', dir: 'asc' }))).toEqual(['shares', 'bonds', 'funds', 'crypto', 'net'])
  })

  it('sorts by percent with a missing percent last', () => {
    expect(keys(sortPeriodRows(ROWS, { key: 'weekPct', dir: 'desc' }))).toEqual(['bonds', 'shares', 'crypto', 'funds', 'net'])
  })

  it('sorts by value numerically (not as text) and by label', () => {
    const rows = [row('a', '9', none), row('b', '10', none), row('c', '-200', none)]
    expect(keys(sortPeriodRows(rows, { key: 'value', dir: 'desc' }))).toEqual(['b', 'a', 'c'])
    expect(keys(sortPeriodRows(ROWS, { key: 'label', dir: 'asc' }))).toEqual(['bonds', 'crypto', 'funds', 'shares', 'net'])
  })

  it('sorts the assets under a class the same way, without changing the given rows', () => {
    const children = [row('x', '1', v('1')), row('y', '2', v('3')), row('z', '3', v('2'))]
    const rows = [row('shares', '6', v('6'), { children })]
    const sorted = sortPeriodRows(rows, { key: 'week', dir: 'desc' })
    expect(keys(sorted[0].children!)).toEqual(['y', 'z', 'x'])
    expect(keys(children)).toEqual(['x', 'y', 'z'])
  })
})

describe('remembered sort', () => {
  it('round-trips, and clears when the table goes back to its own order', () => {
    savePeriodSort('t', { key: 'monthPct', dir: 'asc' })
    expect(loadPeriodSort('t')).toEqual({ key: 'monthPct', dir: 'asc' })
    savePeriodSort('t', null)
    expect(loadPeriodSort('t')).toBeNull()
  })

  it('ignores garbage, unknown keys and a missing id', () => {
    window.localStorage.setItem('wallet.dashboard.classSort.t', '{oops')
    expect(loadPeriodSort('t')).toBeNull()
    window.localStorage.setItem('wallet.dashboard.classSort.t', JSON.stringify({ key: 'name', dir: 'asc' }))
    expect(loadPeriodSort('t')).toBeNull()
    expect(loadPeriodSort(undefined)).toBeNull()
  })
})
