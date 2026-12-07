// The share of net worth series behind the Invest hero's chart switch: the invest portfolio's share at each invest point, oldest first.
import type { components } from '@/api/schema'
import { investShares } from '@/lib/investShare'
import { toPlotNumber } from '@/lib/money'
import { monthsBefore } from '@/lib/periods'
import { PERIOD_MONTHS, type WeeklyPeriod } from '@/lib/weeklyChanges'

type InvestPoint = components['schemas']['InvestPortfolioPoint']
type Summary = components['schemas']['SnapshotSummary']

/** A share point: `share` is a percent decimal string. */
export interface SharePoint {
  date: string
  share: string
}

/** Fewer points than this and the share chart is not offered: a line needs two. */
export const MIN_SHARE_POINTS = 2

/**
 * The share at every invest point that has one, oldest first. Points after `latestDate` (a manual month-end point can lie
 * in the future) are left out; the period counts back from `latestDate` (All keeps everything up to it).
 */
export function investShareSeries(points: readonly InvestPoint[], summaries: readonly Summary[], period: WeeklyPeriod, latestDate: string): SharePoint[] {
  const upToNow = points.filter((p) => p.date <= latestDate)
  const shares = investShares(upToNow, summaries, upToNow.map((p) => p.date))
  const all = [...shares].map(([date, share]) => ({ date, share })).sort((a, b) => a.date.localeCompare(b.date))
  const months = PERIOD_MONTHS[period]
  if (months === null) return all
  const start = monthsBefore(latestDate, months)
  return all.filter((p) => p.date >= start)
}

/**
 * Evenly spaced round y ticks (in percent) that enclose the plotted values. The step (1, 2, 5, 10 or 20) is the smallest
 * that gives five intervals or fewer over the raw range; rounding outwards can add one. A flat series gets one step
 * below it. The axis is limited to 0-100 only when the values are inside that range.
 */
export function shareAxis(values: readonly number[]): { domain: [number, number]; ticks: number[] } {
  if (!values.length) return { domain: [0, 100], ticks: [0, 25, 50, 75, 100] }
  const min = Math.min(...values)
  const max = Math.max(...values)
  const step = [1, 2, 5, 10, 20].find((s) => (max - min) / s <= 5) ?? 20
  const inRange = min >= 0 && max <= 100
  let low = Math.floor(min / step) * step
  let high = Math.ceil(max / step) * step
  if (low === high) {
    low -= step
    if (inRange) low = Math.max(0, low)
    high = Math.max(high, low + step)
  }
  if (inRange) high = Math.min(100, high)
  const ticks: number[] = []
  for (let t = low; t <= high; t += step) ticks.push(t)
  return { domain: [low, high], ticks }
}

/** Plot points for the chart; the only place a percent string becomes a number. */
export function sharePlotData(series: readonly SharePoint[]): { date: string; value: number }[] {
  return series.map((p) => ({ date: p.date, value: toPlotNumber(p.share) }))
}
