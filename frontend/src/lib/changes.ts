import type { components } from '@/api/schema'
import { addDays } from '@/lib/dates'
import { ASSET_CLASS_ORDER, type AssetClass } from '@/lib/labels'
import { compareDecimal, decimalAbs, decimalSub, decimalSum, isZero, percentOf, toPlotNumber } from '@/lib/money'

type Item = components['schemas']['SnapshotItemRead']
type Issue = components['schemas']['SnapshotIssue']
type Detail = components['schemas']['SnapshotDetail']
type Summary = components['schemas']['SnapshotSummary']

export interface ChangeRow {
  positionId: number
  name: string
  /** The position's currency (this week's row, else last week's). */
  ccy: string
  /** The row's asset class (this week's row, else last week's). */
  assetClass: AssetClass
  /** Value in RUB last week; "0" for a position that is new this week. */
  last: string
  /** Value in RUB now; "0" for a position removed from this week. */
  now: string
  delta: string
  /** Change relative to |last week|, 2 fraction digits; null when last week was zero (no base to compare with). */
  percent: string | null
  largeChange: boolean
  isNew: boolean
  /** In the investment portfolio this week or last week (the flag on either row). */
  inInvest: boolean
}

/**
 * Per position: last week's value vs this week's, in RUB (`value_base`), exact decimal math. Sorted by |delta| descending
 * (ties by name). Positions only on one side count as 0 on the other. Rows without a position id are skipped.
 */
export function changeRows(now: readonly Item[], last: readonly Item[], issues: readonly Issue[]): ChangeRow[] {
  const flagged = new Set(issues.filter((i) => i.code === 'large_change' && i.position_id !== null).map((i) => i.position_id!))
  const before = new Map(last.filter((i) => i.position_id !== null).map((i) => [i.position_id!, i]))
  const current = new Map(now.filter((i) => i.position_id !== null).map((i) => [i.position_id!, i]))
  const ids = new Set([...before.keys(), ...current.keys()])
  const rows: ChangeRow[] = [...ids].map((id) => {
    const a = before.get(id)
    const b = current.get(id)
    const lastValue = a?.value_base ?? '0'
    const nowValue = b?.value_base ?? '0'
    const delta = decimalSub(nowValue, lastValue)
    return {
      positionId: id,
      name: b?.position_name ?? a?.position_name ?? `Position ${id}`,
      ccy: (b ?? a)!.ccy,
      assetClass: (b ?? a)!.asset_class,
      last: lastValue,
      now: nowValue,
      delta,
      percent: isZero(lastValue) ? null : percentOf(delta, decimalAbs(lastValue), 2),
      largeChange: flagged.has(id),
      isNew: a === undefined,
      inInvest: Boolean(a?.in_invest_portfolio || b?.in_invest_portfolio),
    }
  })
  return rows.sort((x, y) => compareDecimal(decimalAbs(y.delta), decimalAbs(x.delta)) || x.name.localeCompare(y.name))
}

export interface ClassChangeRow {
  /** null for the final Net worth row. */
  assetClass: AssetClass | null
  last: string
  now: string
  delta: string
  /** Relative to |last week|, 2 fraction digits; null when last week was zero. */
  percent: string | null
}

function changeOf(assetClass: AssetClass | null, last: string, now: string): ClassChangeRow {
  const delta = decimalSub(now, last)
  return { assetClass, last, now, delta, percent: isZero(last) ? null : percentOf(delta, decimalAbs(last), 2) }
}

/**
 * Per asset class: last week vs this week in RUB, from the snapshots' own `by_asset_class` totals. Sorted by this week's
 * value, largest first (a class that is zero this week comes after the others; ties keep the global class order);
 * liabilities come last. Classes with no value in either week are left out. Liabilities are negative, so a debt shrinking
 * gives a positive delta (an improvement). The final row is Net worth, taken from `totals`.
 */
export function classChangeRows(now: Detail, last: Detail): ClassChangeRow[] {
  const value = (d: Detail, c: AssetClass) => d.by_asset_class.find((x) => x.asset_class === c)?.value_base ?? '0'
  const rows = ASSET_CLASS_ORDER.map((c) => changeOf(c, value(last, c), value(now, c)))
    .filter((r) => !isZero(r.last) || !isZero(r.now))
    .sort((x, y) => Number(x.assetClass === 'liability') - Number(y.assetClass === 'liability') || compareDecimal(y.now, x.now))
  return [...rows, changeOf(null, last.totals.net_worth_base, now.totals.net_worth_base)]
}

/**
 * The investment portfolio per asset class: only rows flagged `in_invest_portfolio` count, each week by its own rows' flags
 * (this week's flag for this week, last week's for last week). Sorted by this week's value, largest first (ties keep the
 * global class order); classes with no flagged value in either week are left out. The final row (assetClass null) is the
 * portfolio total. Empty when nothing is flagged in either week.
 */
export function investChangeRows(now: Detail, last: Detail): ClassChangeRow[] {
  const sums = (d: Detail) => {
    const flagged = d.items.filter((i) => i.in_invest_portfolio)
    return { flagged, byClass: (c: AssetClass) => decimalSum(flagged.filter((i) => i.asset_class === c).map((i) => i.value_base)) }
  }
  const a = sums(last)
  const b = sums(now)
  const rows = ASSET_CLASS_ORDER.map((c) => changeOf(c, a.byClass(c), b.byClass(c)))
    .filter((r) => !isZero(r.last) || !isZero(r.now))
    .sort((x, y) => compareDecimal(y.now, x.now))
  if (a.flagged.length === 0 && b.flagged.length === 0) return []
  return [...rows, changeOf(null, decimalSum(a.flagged.map((i) => i.value_base)), decimalSum(b.flagged.map((i) => i.value_base)))]
}

export type TrendRange = 'weeks12' | 'months6' | 'months12' | 'all'

export interface TrendPoint {
  date: string
  /** Final snapshots (solid line). */
  value?: number
  /** This week's draft (dashed, marked); the last final point repeats its value here so the dash connects. */
  draft?: number
}

/**
 * Net worth over time from the snapshot list: the final weeks inside the range, then this draft as a visually
 * separate last point. Totals come from the list (never recomputed); only the plot values are numbers.
 * `draftNetWorth` is the draft's own total (fresher than the list while editing).
 */
export function trendPoints(list: readonly Summary[], draft: { date: string; netWorth: string }, range: TrendRange): TrendPoint[] {
  const start =
    range === 'weeks12' ? undefined : range === 'months6' ? addDays(draft.date, -182) : range === 'months12' ? addDays(draft.date, -365) : undefined
  const finals = list
    .filter((s) => s.status === 'final' && s.date < draft.date)
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((s) => start === undefined || s.date >= start)
  const shown = range === 'weeks12' ? finals.slice(-12) : finals
  const points: TrendPoint[] = shown.map((s) => ({ date: s.date, value: toPlotNumber(s.totals.net_worth_base) }))
  const draftValue = toPlotNumber(draft.netWorth)
  const lastFinal = points[points.length - 1]
  if (lastFinal) lastFinal.draft = lastFinal.value
  points.push({ date: draft.date, draft: draftValue })
  return points
}
