import type { PeriodKey, PeriodRow } from '@/lib/classPeriods'
import { isTotalRow } from '@/lib/classPeriodsSort'
import { compareDecimal, decimalSub, decimalSum, isNegative, roundsToZero, toPlotNumber } from '@/lib/money'

/** One bar of the waterfall: a class (or the not comparable remainder), its signed change and the running total around it. */
export interface WaterfallStep {
  /** The class key, or `other` for the remainder. */
  key: string
  label: string
  /** The signed change in the display currency, as a decimal string. */
  delta: string
  /** The running total relative to the start, before and after this step. For bar geometry only, never displayed. */
  from: number
  to: number
}

export interface Waterfall {
  steps: WaterfallStep[]
  /** The total row's change over the period and its percent (undefined when the baseline is zero). */
  delta: string
  percent: string | undefined
  /** The total at the baseline and now. */
  start: string
  end: string
}

export const PERIOD_LABEL: Record<PeriodKey, string> = { week: 'Week', month: 'Month', m3: '3M', m6: '6M', ytd: 'YTD' }

/**
 * The change of the total over one period, split by class; `undefined` when the total has no baseline for the period.
 * Steps are the classes whose change does not round to zero. Whatever the steps do not cover (classes that are netted or
 * have no baseline, and changes too small to show) is one `Not comparable` step, so the bars always add up to the net
 * change; it is left out when it rounds to zero. Gains come first, largest first, then losses, largest loss first.
 * Asset children are ignored.
 */
export function waterfall(rows: PeriodRow[], period: PeriodKey): Waterfall | undefined {
  const total = rows.find(isTotalRow)
  const cell = total?.cells[period]
  if (!total || !cell || cell.kind !== 'value') return undefined
  const shown = rows.filter((r) => !isTotalRow(r)).flatMap((r) => {
    const c = r.cells[period]
    return c.kind === 'value' && !roundsToZero(c.delta) ? [{ key: r.key, label: r.label, delta: c.delta }] : []
  })
  const rest = decimalSub(cell.delta, decimalSum(shown.map((c) => c.delta)))
  const items = [...shown, ...(roundsToZero(rest) ? [] : [{ key: 'other', label: 'Not comparable', delta: rest }])]
  const gains = items.filter((i) => !isNegative(i.delta)).sort((a, b) => compareDecimal(b.delta, a.delta))
  const losses = items.filter((i) => isNegative(i.delta)).sort((a, b) => compareDecimal(a.delta, b.delta))
  let run = 0
  const steps = [...gains, ...losses].map((i): WaterfallStep => {
    const from = run
    run += toPlotNumber(i.delta)
    return { ...i, from, to: run }
  })
  return { steps, delta: cell.delta, percent: cell.percent, start: decimalSub(total.value, cell.delta), end: total.value }
}
