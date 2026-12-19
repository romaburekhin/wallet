import type { components } from '@/api/schema'
import { classesByLatestValue } from '@/lib/history'
import { ASSET_CLASS_LABEL, type AssetClass } from '@/lib/labels'
import { isZero } from '@/lib/money'
import { periodBaseline, type Period } from '@/lib/periods'
import { classWeeks, netWorthWeeks, weeklyChanges, type WeekValue } from '@/lib/weeklyChanges'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['AssetClassHistoryPoint']

export type PeriodKey = 'week' | Period

/** The period columns of the table, in order. */
export const PERIOD_KEYS: readonly PeriodKey[] = ['week', 'month', 'm3', 'm6', 'ytd']

/** The baseline week of every period: Week is the week before the latest, the others come from `periodBaseline`. */
export function periodBaselines(dates: readonly { date: string }[], latestDate: string, previousDate: string | undefined): Record<PeriodKey, string | undefined> {
  const of = (p: Period) => periodBaseline([...dates], latestDate, p)?.date
  return { week: previousDate, month: of('month'), m3: of('m3'), m6: of('m6'), ytd: of('ytd') }
}

/** One cell per period for a series of weeks. */
export function periodCells(weeks: readonly WeekValue[], baselines: Record<PeriodKey, string | undefined>, latestDate: string, convert: (v: string, d: string) => string, cls?: AssetClass): Record<PeriodKey, PeriodCell> {
  return Object.fromEntries(PERIOD_KEYS.map((k) => [k, periodCell(weeks, baselines[k], latestDate, convert, cls)])) as Record<PeriodKey, PeriodCell>
}

/**
 * One period cell. `none`: no baseline week for the period. `netted`: the baseline and the latest week are not
 * comparable for receivables and liabilities (one is a netted spreadsheet week, the other is split). `value`: the
 * change in the display currency (converted at each week's own date, then subtracted) and its percent of |baseline|,
 * undefined when the baseline is zero or the class is missing there.
 */
export type PeriodCell = { kind: 'none' } | { kind: 'netted' } | { kind: 'value'; delta: string; percent: string | undefined }

export interface PeriodRow {
  /** A class, `net`, or in the Invest mode `invest` (the total) and an asset's key. */
  key: string
  label: string
  /** The total row of the table (Net worth, Invest portfolio): not clickable, set apart by a heavier rule. */
  isTotal?: boolean
  /** Longer name for a tooltip (an asset's name and ticker). */
  title?: string
  /** The class an asset row sits under, part of its accessible name. */
  groupLabel?: string
  /** Rows shown under this one when it is expanded (the assets of an invest class). */
  children?: PeriodRow[]
  /** The latest week's value in the display currency. */
  value: string
  cells: Record<PeriodKey, PeriodCell>
}

export interface ClassPeriods {
  rows: PeriodRow[]
  /** Some cell is not comparable because of the netted/split boundary (the card explains it in a footnote). */
  hasNetted: boolean
}

export function periodCell(weeks: readonly WeekValue[], baselineDate: string | undefined, latestDate: string, convert: (v: string, d: string) => string, cls?: AssetClass): PeriodCell {
  const prev = baselineDate === undefined ? undefined : weeks.find((w) => w.date === baselineDate)
  const cur = weeks.find((w) => w.date === latestDate)
  if (!prev || !cur) return { kind: 'none' }
  // The same math and the same netted/split rule as the Weekly change chart: no change comes back for a skipped pair.
  const [change] = weeklyChanges([prev, cur], 'amount', convert, cls)
  return change ? { kind: 'value', delta: change.delta, percent: change.percent } : { kind: 'netted' }
}

/**
 * The "Changes by asset class" rows: the classes present in the latest final week (largest first), a Liabilities row when
 * there is one, then Net worth. Baselines are the hero's: Week is the previous final week, Month, 3M, 6M and YTD come from
 * `periodBaseline`. Class values come from the history at the baseline date, net worth from the snapshot totals.
 * `finals` are the final snapshots, newest first; `latest` is the first of them.
 */
export function classPeriods(points: readonly Point[], finals: readonly Summary[], convert: (valueBase: string, date: string) => string): ClassPeriods {
  const latest = finals[0]
  if (!latest) return { rows: [], hasNetted: false }
  const baselines = periodBaselines(finals, latest.date, finals[1]?.date)
  const cellsFor = (weeks: readonly WeekValue[], cls?: AssetClass) => periodCells(weeks, baselines, latest.date, convert, cls)
  const pointAt = (date: string | undefined) => (date === undefined ? undefined : points.find((p) => p.date === date))
  const valueAt = (point: Point | undefined, cls: AssetClass) => point?.by_asset_class.find((t) => t.asset_class === cls)?.value_base
  const latestPoint = pointAt(latest.date)
  const shown = [latestPoint, ...PERIOD_KEYS.map((k) => pointAt(baselines[k]))]
  // Every class, liabilities included, that is non-zero in the latest week or at any baseline gets a row, so the row deltas
  // add up to the net worth delta. A class that is zero or absent everywhere has none.
  const used = (cls: AssetClass) => shown.some((p) => {
    const v = valueAt(p, cls)
    return v !== undefined && !isZero(v)
  })
  const classRow = (cls: AssetClass): PeriodRow => ({
    key: cls,
    label: ASSET_CLASS_LABEL[cls],
    value: convert(valueAt(latestPoint, cls) ?? '0', latest.date), // gone now: 0
    cells: cellsFor(classWeeks(points, finals, cls), cls),
  })
  const order = classesByLatestValue([...points])
  const assets = order.filter((c) => c !== 'liability' && used(c)).map(classRow)
  const liabilities = used('liability') ? [classRow('liability')] : []
  const net: PeriodRow = {
    key: 'net',
    isTotal: true,
    label: 'Net worth',
    value: convert(latest.totals.net_worth_base, latest.date),
    cells: cellsFor(netWorthWeeks(finals)),
  }
  // Net worth baselines come from the snapshot totals, not the history, so a baseline without a history point still counts.
  const rows = [...assets, ...liabilities, net]
  return { rows, hasNetted: rows.some((r) => Object.values(r.cells).some((c) => c.kind === 'netted')) }
}
