import type { AssetClass } from '@/lib/labels'
import { SYMBOL } from '@/lib/dashboardDisplay'
import type { DisplayCcy } from '@/lib/displayCurrency'
import { compareDecimal, decimalAbs, formatDate, formatPercent, roundsToZero } from '@/lib/money'
import { inWindow, monthTicks, robustBound, weeklyChanges, type ChangeMode, type WeekValue, type WeeklyChange, type WeeklyPeriod } from '@/lib/weeklyChanges'

/** One input row of the heatmap: net worth (`cls` undefined) or an asset class, with its final weeks. */
export interface HeatmapSeries {
  key: string
  label: string
  cls?: AssetClass
  weeks: readonly WeekValue[]
  /** Invest mode: an asset row; plain rows (net worth, classes, the invest total) have none. */
  kind?: 'asset'
  /** The asset class of an invest asset row (its colour dot). */
  group?: AssetClass
  /** Tooltip for the row label (an asset's name and ticker). */
  title?: string
  /** The class label of an asset row, part of its accessible name. */
  groupLabel?: string
}

/**
 * Why a cell has no colour: `netted` = a receivable or liability week that cannot be compared with its neighbour because
 * one of the two weeks stores receivables as a netted line; `none` = no percent exists (previous value zero or missing) or
 * the series has no row for that week.
 */
export type MissingReason = 'netted' | 'none'

export interface HeatmapCell {
  date: string
  change?: WeeklyChange
  missing?: MissingReason
  /** Signed colour strength in -1..1 against the shared bound; 0 for flat and for missing cells. */
  intensity: number
}

export interface HeatmapRow {
  key: string
  label: string
  kind?: 'asset'
  group?: AssetClass
  title?: string
  groupLabel?: string
  cells: HeatmapCell[]
}

export interface Heatmap {
  /** One column per week in the window, oldest first. */
  dates: string[]
  rows: HeatmapRow[]
  /** The one bound shared by all rows (percent points or base-currency units). */
  bound: number
  /** A dotted cell is visible because of a netted receivable or liability week. */
  hasNetted: boolean
  /** Any dotted cell is visible (netted, or no earlier value to compare with). */
  hasMissing: boolean
}

/** Flat at display precision: an amount that rounds to 0 in whole currency units, a percent under 0.05 (shown as 0.0%). */
export function isFlatChange(change: WeeklyChange, mode: ChangeMode): boolean {
  if (mode === 'percent') return change.percent === undefined || compareDecimal(decimalAbs(change.percent), '0.05') < 0
  return roundsToZero(change.delta)
}

const NETTED_CLASSES: readonly AssetClass[] = ['receivable', 'liability']

/**
 * Signed strength of a plotted value against the bound: sqrt(|v| / bound) clamped to 1, so small moves are still
 * visibly tinted while the shared scale stays comparable. Exactly 0 stays 0.
 */
export function intensityOf(plot: number, bound: number): number {
  if (plot === 0 || !(bound > 0)) return 0
  return Math.sign(plot) * Math.sqrt(Math.min(1, Math.abs(plot) / bound))
}

/** The strongest share of the signal colour mixed into a cell, so text on top stays readable in both themes. */
export const HEAT_MAX_MIX = 45
/** Even the faintest non-flat cell gets this much colour, so a small move is still visibly mint or coral. */
export const HEAT_MIN_MIX = 18

/** CSS background for an intensity: a mix of --positive or --negative into the card colour; flat has none. */
export function heatBackground(intensity: number): string | undefined {
  if (intensity === 0) return undefined
  const mix = Math.round(HEAT_MIN_MIX + (HEAT_MAX_MIX - HEAT_MIN_MIX) * Math.abs(intensity))
  const token = intensity > 0 ? '--heat-positive' : '--heat-negative'
  return `color-mix(in srgb, var(${token}) ${mix}%, var(--card))`
}

/**
 * Builds the grid. Changes are computed on the full history per row and then cut to the window, exactly as the Weekly
 * change line chart does; the columns are the weeks of the net worth row inside the window (plus any week another row has).
 */
export function buildHeatmap(
  series: readonly HeatmapSeries[],
  mode: ChangeMode,
  convert: (valueBase: string, date: string) => string,
  latestDate: string,
  period: WeeklyPeriod,
): Heatmap {
  const perRow = series.map((s) => {
    const changes = inWindow(weeklyChanges(s.weeks, mode, convert, s.cls), latestDate, period)
    return { s, byDate: new Map(changes.map((c) => [c.date, c])) }
  })
  // The column set does not depend on the units: amount-mode changes of net worth exist for every week with a predecessor.
  const net = series.find((s) => s.cls === undefined)
  const netColumns = net ? inWindow(weeklyChanges(net.weeks, 'amount', convert), latestDate, period).map((c) => c.date) : []
  const dates = [...new Set([...netColumns, ...perRow.flatMap((r) => [...r.byDate.keys()])])].sort()
  const bound = robustBound(
    perRow.flatMap((r) => [...r.byDate.values()].map((c) => c.plot)),
    mode,
  )
  let hasNetted = false
  let hasMissing = false
  const rows = perRow.map(({ s, byDate }): HeatmapRow => {
    const index = new Map(s.weeks.map((w, i) => [w.date, i]))
    const cells = dates.map((date): HeatmapCell => {
      const change = byDate.get(date)
      if (change) return { date, change, intensity: isFlatChange(change, mode) ? 0 : intensityOf(change.plot, bound) }
      const i = index.get(date)
      const nettedGap = s.cls !== undefined && NETTED_CLASSES.includes(s.cls) && i !== undefined && i > 0 && s.weeks[i - 1].netted !== s.weeks[i].netted
      if (nettedGap) hasNetted = true
      hasMissing = true
      return { date, missing: nettedGap ? 'netted' : 'none', intensity: 0 }
    })
    return { key: s.key, label: s.label, kind: s.kind, group: s.group, title: s.title, groupLabel: s.groupLabel, cells }
  })
  return { dates, rows, bound, hasNetted, hasMissing }
}

const compactAmount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1, signDisplay: 'exceptZero' })
const smallAmount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0, signDisplay: 'exceptZero' })
const monthOnly = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })

/**
 * Month labels for the header: one per month at its first week, never closer than a share of the columns to the previous
 * kept one, so labels do not collide at any column count. The year shows on the first label and on January ("Oct 2025",
 * "Nov", "Dec", "Jan 2026"). Two priorities:
 * - January wins a collision: the previous kept label is dropped instead, so the year change is always labelled.
 * - The first label yields to the second when its month has only a week or two in the window (or collides with it); the
 *   second then carries the year.
 */
export function monthLabels(dates: readonly string[]): Map<string, string> {
  const sorted = [...dates].sort()
  const minGap = Math.max(1, Math.ceil(sorted.length * 0.09))
  const ticks = monthTicks(sorted)
  if (ticks.length > 1 && sorted.indexOf(ticks[1]) - sorted.indexOf(ticks[0]) < Math.max(minGap, 3)) ticks.shift()
  const kept: string[] = []
  for (const d of ticks) {
    const last = kept.length ? sorted.indexOf(kept[kept.length - 1]) : -Infinity
    if (sorted.indexOf(d) - last < minGap) {
      if (d.slice(5, 7) !== '01') continue
      kept.pop()
    }
    kept.push(d)
  }
  return new Map(kept.map((d, k) => [d, k === 0 || d.slice(5, 7) === '01' ? formatDate(d, 'short') : monthOnly.format(new Date(`${d}T00:00:00Z`))]))
}

/**
 * The short text printed in a cell: "+1.2" for percent, "+931" or "+75K" for amounts, without units (`cellLabel` adds them).
 * Display only; the exact values stay in the tooltip.
 */
export function compactLabel(change: WeeklyChange, mode: ChangeMode): string {
  if (mode === 'percent') {
    if (change.percent === undefined) return ''
    return formatPercent(change.percent, true).replace('%', '')
  }
  const value = change.delta as `${number}` as unknown as number
  // Under 1,000 an integer ("-221"); K and M forms keep one decimal. Round first, so 999.7 reads "+1K" like the tooltip's 1,000.
  return compareDecimal(decimalAbs(change.delta), '999.5') < 0 ? smallAmount.format(value) : compactAmount.format(Math.round(value))
}

/** Cell text with its unit, so the two numbers in a cell can't be confused: "+1.3%" and "+₽69.8K". */
export function cellLabel(change: WeeklyChange, mode: ChangeMode, ccy: DisplayCcy): string {
  const text = compactLabel(change, mode)
  if (!text) return text
  if (mode === 'percent') return `${text}%`
  const symbol = SYMBOL[ccy]
  return /^[+-]/.test(text) ? `${text[0]}${symbol}${text.slice(1)}` : `${symbol}${text}`
}
