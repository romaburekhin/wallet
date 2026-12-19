import { describe, expect, it } from 'vitest'
import type { PeriodCell, PeriodRow } from '@/lib/classPeriods'
import { BAR_MAX, BAR_MIN, barScale, barWidth } from './classPeriodsBars'

const v = (delta: string): PeriodCell => ({ kind: 'value', delta, percent: undefined })
const none: PeriodCell = { kind: 'none' }
const row = (key: string, month: PeriodCell, isTotal = false): PeriodRow => ({ key, label: key, value: '0', isTotal, cells: { week: none, month, m3: none, m6: none, ytd: none } })

describe('barScale', () => {
  it('is the largest absolute class change of each column, without the total row', () => {
    const scale = barScale([row('bond', v('-400')), row('deposit', v('300')), row('crypto', none), row('net', v('-900'), true)])
    expect(scale.month).toBe(400)
    expect(scale.week).toBe(0)
  })
})

describe('barWidth', () => {
  it('follows the amount, not the percent: a bigger loss gets a longer bar', () => {
    expect(barWidth('-400', 400)).toBe(BAR_MAX)
    expect(barWidth('-200', 400)).toBe(BAR_MAX / 2)
    expect(barWidth('300', 400)).toBeGreaterThan(barWidth('-200', 400))
  })

  it('keeps a tiny change visible and caps the total row at the column maximum', () => {
    expect(barWidth('1', 500000)).toBe(BAR_MIN)
    expect(barWidth('-900', 400)).toBe(BAR_MAX)
    expect(barWidth('5', 0)).toBe(BAR_MIN)
  })
})
