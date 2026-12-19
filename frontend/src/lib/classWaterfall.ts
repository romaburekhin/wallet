import type { PeriodKey, PeriodRow } from '@/lib/classPeriods'
import { isTotalRow } from '@/lib/classPeriodsSort'
import { compareDecimal, decimalSub, decimalSum, isNegative, roundsToZero, toPlotNumber } from '@/lib/money'

/** One bar of the waterfall: a class (or the not comparable remainder), its signed change and the running total around it. */
export interface WaterfallStep {
  /** A class key, `other` (not comparable), an asset's key, or `<classKey>:other` (a class's small changes). */
  key: string
  label: string
  /** The signed change in the display currency, as a decimal string. */
  delta: string
  /** The running total relative to the start, before and after this step. For bar geometry only, never displayed. */
  from: number
  to: number
  /** A tooltip with the longer name (an asset's name and ticker). */
  title?: string
  /** The assets under a class step, chained from this step's `from` to its `to`; absent when the class has none. */
  children?: WaterfallStep[]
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

type Item = { key: string; label: string; delta: string; title?: string }

/** Gains first (largest first), then losses (largest loss first), laid end to end from `startAt`. */
function chain(items: Item[], startAt: number): WaterfallStep[] {
  const gains = items.filter((i) => !isNegative(i.delta)).sort((a, b) => compareDecimal(b.delta, a.delta))
  const losses = items.filter((i) => isNegative(i.delta)).sort((a, b) => compareDecimal(a.delta, b.delta))
  let run = startAt
  return [...gains, ...losses].map((i): WaterfallStep => {
    const from = run
    run += toPlotNumber(i.delta)
    return { ...i, from, to: run }
  })
}

/**
 * The assets of one class as steps under the class's own step. Assets whose cell is a value that does not round to zero
 * are shown (an asset bought or sold in the period has a value in only one week, so its change is its own step); whatever
 * they do not cover is the asset moves that each round to zero, collected into one `Small changes` step, left out when
 * it rounds to zero too. The chain starts at the parent's `from` and ends at its `to`.
 * Empty when the class has no assets.
 */
export function assetSteps(row: PeriodRow, period: PeriodKey, parent: WaterfallStep): WaterfallStep[] {
  if (!row.children?.length) return []
  const shown = row.children.flatMap((c): Item[] => {
    const cell = c.cells[period]
    return cell.kind === 'value' && !roundsToZero(cell.delta) ? [{ key: c.key, label: c.label, delta: cell.delta, ...(c.title ? { title: c.title } : {}) }] : []
  })
  const rest = decimalSub(parent.delta, decimalSum(shown.map((c) => c.delta)))
  const steps = chain([...shown, ...(roundsToZero(rest) ? [] : [{ key: `${row.key}:other`, label: 'Small changes', delta: rest }])], parent.from)
  // Float sums can drift in the last digits; the chain must land exactly on the class's end.
  if (steps.length) steps[steps.length - 1].to = parent.to
  return steps
}

/**
 * The change of the total over one period, split by class; `undefined` when the total has no baseline for the period.
 * Steps are the classes whose change does not round to zero. Whatever the steps do not cover (classes that are netted or
 * have no baseline, and changes too small to show) is one `Not comparable` step, so the bars always add up to the net
 * change; it is left out when it rounds to zero. Gains come first, largest first, then losses, largest loss first.
 * A class step with asset children carries them as `children` (see `assetSteps`).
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
  const steps = chain(items, 0).map((st) => {
    const r = rows.find((x) => x.key === st.key)
    const children = r ? assetSteps(r, period, st) : []
    return children.length ? { ...st, children } : st
  })
  return { steps, delta: cell.delta, percent: cell.percent, start: decimalSub(total.value, cell.delta), end: total.value }
}
