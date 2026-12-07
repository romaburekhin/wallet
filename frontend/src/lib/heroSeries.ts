// The dashboard hero chart: net worth and the investment portfolio on one date axis.
import type { components } from '@/api/schema'
import { toPlotNumber } from '@/lib/money'
import { periodBaseline } from '@/lib/periods'

type InvestPoint = components['schemas']['InvestPortfolioPoint']

/** An amount already converted to the display currency, at the rate of its own date. */
export interface DatedAmount {
  date: string
  value: string
}

export interface HeroPoint {
  date: string
  /** Net worth; null on a date that only has an invest-portfolio point. */
  value: number | null
  /** Investment portfolio; null on a date that only has a net-worth point. */
  invest: number | null
}

/**
 * Invest-portfolio points for the chart in the display currency, each converted at its own date. Points dated after
 * `latestDate` (the latest final week) are dropped first: a manual fact for a month without a final week is dated on the
 * month's last day, which can lie in the future. A remaining point without a rate is not shown and counted in `missing`
 * (a missing rate is never treated as 1; RUB has a rate on every date).
 */
export function investInDisplay(
  points: readonly InvestPoint[],
  convert: (valueBase: string, date: string) => string,
  hasRate: (date: string) => boolean,
  latestDate: string,
): { shown: DatedAmount[]; missing: number } {
  const upToNow = points.filter((p) => p.date <= latestDate)
  const rated = upToNow.filter((p) => hasRate(p.date))
  return { shown: rated.map((p) => ({ date: p.date, value: convert(p.value_base, p.date) })), missing: upToNow.length - rated.length }
}

/**
 * Joins the two series by date, oldest first. A date in only one series is kept with null for the other, so the invest
 * line is drawn through weeks that have no net-worth point (the chart joins across the gaps). Plot numbers only.
 */
export function mergeHeroSeries(net: readonly DatedAmount[], invest: readonly DatedAmount[]): HeroPoint[] {
  const byDate = new Map<string, HeroPoint>()
  for (const n of net) byDate.set(n.date, { date: n.date, value: toPlotNumber(n.value), invest: null })
  for (const i of invest) {
    const cur = byDate.get(i.date) ?? { date: i.date, value: null, invest: null }
    byDate.set(i.date, { ...cur, invest: toPlotNumber(i.value) })
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/** A point of the Invest-mode chart: the invest portfolio alone, as a plot number. */
export interface InvestAreaPoint {
  date: string
  value: number
}

/** The invest series (already converted, each point at its own date) as plot points, oldest first. */
export function investAreaSeries(shown: readonly DatedAmount[]): InvestAreaPoint[] {
  return [...shown].sort((a, b) => a.date.localeCompare(b.date)).map((p) => ({ date: p.date, value: toPlotNumber(p.value) }))
}

export interface InvestHeroDelta {
  label: 'Week' | 'Month' | 'YTD'
  /** The baseline value, converted at its own date; undefined when the series does not reach back that far. */
  previous?: string
  date?: string
}

/**
 * The Invest hero: the latest point of the series and its Week, Month and YTD baselines, by the net-worth hero's rules.
 * Week is the point before the latest one, Month the newest point on or before one month earlier, YTD the newest on or
 * before 31 December of the previous year (`periodBaseline`). A period with no such point keeps its row without a
 * baseline (the hero shows a dash). `shown` holds the points on or before the latest final week, already converted;
 * the result is undefined when it is empty.
 */
export function investHero(shown: readonly DatedAmount[]): { value: string; date: string; deltas: InvestHeroDelta[] } | undefined {
  const newestFirst = [...shown].sort((a, b) => b.date.localeCompare(a.date))
  const latest = newestFirst[0]
  if (!latest) return undefined
  const row = (label: InvestHeroDelta['label'], baseline: DatedAmount | undefined): InvestHeroDelta => ({ label, previous: baseline?.value, date: baseline?.date })
  return {
    value: latest.value,
    date: latest.date,
    deltas: [row('Week', newestFirst[1]), row('Month', periodBaseline(newestFirst, latest.date, 'month')), row('YTD', periodBaseline(newestFirst, latest.date, 'ytd'))],
  }
}
