import type { components } from '@/api/schema'
import type { AssetClass } from '@/lib/labels'
import { monthsBefore } from '@/lib/periods'
import { decimalAbs, decimalSub, isZero, percentOf, toPlotNumber } from '@/lib/money'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['AssetClassHistoryPoint']

/** One final week of a series, in base currency (RUB). `value` is undefined when the class has no row that week. */
export interface WeekValue {
  date: string
  value: string | undefined
  /**
   * Receivables are stored as one netted line and there is no liability row: a spreadsheet week without a liability row
   * (the last imported week is already split, like an app week). Only the receivable and liability series use it.
   */
  netted: boolean
}

export type ChangeMode = 'amount' | 'percent'

export interface WeeklyChange {
  /** The week of the column and the week it is compared with. */
  date: string
  previousDate: string
  /** Change in display currency, converted at each week's own date and then subtracted (exact decimal string). */
  delta: string
  /** delta / |previous| * 100; undefined when the previous value is zero or missing. */
  percent: string | undefined
  /** The number the column is drawn with: the delta in amount mode, the percent in percent mode. Geometry only. */
  plot: number
}

/** Classes whose netted weeks are not comparable with split weeks. */
const NETTED_IN_LEGACY: readonly AssetClass[] = ['receivable', 'liability']

/** Net worth of every final week, oldest first. The API order is not relied on. */
export function netWorthWeeks(summaries: readonly Summary[]): WeekValue[] {
  return summaries
    .filter((s) => s.status === 'final')
    .map((s) => ({ date: s.date, value: s.totals.net_worth_base, netted: false })) // net worth is unaffected by the netting
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** The one rule for netted weeks: a spreadsheet week that has no liability row. */
export function isNettedWeek(legacy: boolean, point: Point): boolean {
  return legacy && !point.by_asset_class.some((t) => t.asset_class === 'liability')
}

/** One class over the final weeks of the class history, oldest first; a week without a row for the class has no value. */
export function classWeeks(points: readonly Point[], summaries: readonly Summary[], cls: AssetClass): WeekValue[] {
  const legacyIds = new Set(summaries.filter((s) => s.source === 'legacy_import').map((s) => s.id))
  return [...points]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((p) => ({
      date: p.date,
      value: p.by_asset_class.find((t) => t.asset_class === cls)?.value_base,
      netted: isNettedWeek(legacyIds.has(p.snapshot_id), p),
    }))
}

/**
 * Week-over-week change for each week but the first. Each value is converted at its own date (`convert`) and the
 * converted values are subtracted, the same way the hero does it; percent divides by |previous|.
 *
 * - Amount mode: a missing class counts as 0.
 * - Percent mode: a column is left out when the previous value is missing or zero (no percent exists).
 * - `cls` set to receivable or liability: a comparison is valid only when both weeks are netted or both are split
 *   (`netted` equal); otherwise the week gets no column, in either mode. Net worth (no `cls`) and other classes are unaffected.
 */
export function weeklyChanges(
  weeks: readonly WeekValue[],
  mode: ChangeMode,
  convert: (valueBase: string, date: string) => string,
  cls?: AssetClass,
): WeeklyChange[] {
  const out: WeeklyChange[] = []
  for (let i = 1; i < weeks.length; i++) {
    const prev = weeks[i - 1]
    const cur = weeks[i]
    if (cls && NETTED_IN_LEGACY.includes(cls) && prev.netted !== cur.netted) continue
    const previous = convert(prev.value ?? '0', prev.date)
    const current = convert(cur.value ?? '0', cur.date)
    const delta = decimalSub(current, previous)
    const percent = prev.value === undefined || isZero(previous) ? undefined : percentOf(delta, decimalAbs(previous))
    if (mode === 'percent' && percent === undefined) continue
    out.push({ date: cur.date, previousDate: prev.date, delta, percent, plot: toPlotNumber(mode === 'percent' ? percent! : delta) })
  }
  return out
}

/** A series of the Weekly change card: net worth or one asset class. */
export type Series = 'net' | AssetClass

/** The heatmap's colour bound in percent mode: never tighter than this ... */
export const PERCENT_BOUND_MIN = 5
/** ... and never wider than this (spikes beyond it are pinned to the edge). */
export const PERCENT_BOUND_MAX = 25

/** The p-quantile (nearest rank) of the absolute values; 0 for no values. */
export function percentileAbs(values: readonly number[], p = 0.95): number {
  if (!values.length) return 0
  const sorted = values.map(Math.abs).sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]
}

/** Rounds up to a nice step: 1, 2, 2.5, 5 or 10 times a power of ten. Non-positive input gives 1. */
export function niceCeil(x: number): number {
  if (!(x > 0)) return 1
  const base = 10 ** Math.floor(Math.log10(x))
  for (const m of [1, 2, 2.5, 5, 10]) if (x <= m * base * (1 + 1e-9)) return m * base
  return 10 * base
}

/**
 * The symmetric colour bound for the heatmap: the 95th percentile of |value| over every plotted point, rounded up to a
 * nice step. In percent mode it is kept between PERCENT_BOUND_MIN and PERCENT_BOUND_MAX; in amount mode it is free.
 */
export function robustBound(values: readonly number[], mode: ChangeMode): number {
  const nice = niceCeil(percentileAbs(values))
  return mode === 'percent' ? Math.min(PERCENT_BOUND_MAX, Math.max(PERCENT_BOUND_MIN, nice)) : nice
}

/** The window choices of the Weekly change heatmap: months back from the latest final week, or null for all weeks. */
export const PERIOD_MONTHS = { '3M': 3, '6M': 6, '1Y': 12, All: null } as const
export type WeeklyPeriod = keyof typeof PERIOD_MONTHS

/** Keeps the columns of the weeks on or after the latest final date minus the period's months (All keeps everything). */
export function inWindow(changes: readonly WeeklyChange[], latestDate: string, period: WeeklyPeriod): WeeklyChange[] {
  const months = PERIOD_MONTHS[period]
  if (months === null) return [...changes]
  const start = monthsBefore(latestDate, months)
  return changes.filter((c) => c.date >= start)
}

/**
 * One x-axis tick per month: the first data week of each year-month, oldest first. Weekly dates formatted as month and
 * year would otherwise repeat their labels ("Aug 2026" four times).
 */
export function monthTicks(dates: readonly string[]): string[] {
  const seen = new Set<string>()
  const ticks: string[] = []
  for (const d of [...dates].sort()) {
    const month = d.slice(0, 7)
    if (!seen.has(month)) {
      seen.add(month)
      ticks.push(d)
    }
  }
  return ticks
}
