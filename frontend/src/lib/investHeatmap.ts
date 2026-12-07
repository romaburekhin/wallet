// The Weekly change heatmap in the dashboard's Invest mode: the invest total, then every asset in one list by size.
import { buildHeatmap, type Heatmap, type HeatmapSeries } from '@/lib/changeHeatmap'
import { sortByValueDesc } from '@/lib/breakdowns'
import { assetLabel, assetTitle, assetValueIn, assetWeeks, totalWeeks, weeksOldestFirst, type InvestHistory } from '@/lib/investAssets'
import { ASSET_CLASS_LABEL } from '@/lib/labels'
import { isZero } from '@/lib/money'
import type { ChangeMode, WeeklyPeriod } from '@/lib/weeklyChanges'

/**
 * Series for `buildHeatmap`: "Invest portfolio" first (it sets the columns), then every asset in one flat list, largest
 * first by its value in the latest week regardless of class (ties by label; an asset missing in the latest week counts as
 * 0; a negative one comes last). Asset rows carry no `cls`, so no netted rule applies to them.
 */
export function investHeatmapSeries(history: InvestHistory): HeatmapSeries[] {
  const rows: HeatmapSeries[] = [{ key: 'invest', label: 'Invest portfolio', weeks: totalWeeks(history) }]
  const latest = weeksOldestFirst(history).pop()
  const latestValue = (key: string) => (latest ? (assetValueIn(latest, key) ?? '0') : '0')
  const assets = sortByValueDesc([...history.assets].sort((a, b) => assetLabel(a).localeCompare(assetLabel(b))), (a) => latestValue(a.key))
  for (const a of assets) {
    rows.push({ key: a.key, label: assetLabel(a), kind: 'asset', group: a.asset_class, title: assetTitle(a), groupLabel: ASSET_CLASS_LABEL[a.asset_class], weeks: assetWeeks(history, a.key) })
  }
  return rows
}

/**
 * Builds the invest heatmap and drops the asset rows that have no value in any week the window shows (the first column
 * compares with the week before it, so that week counts).
 */
export function buildInvestHeatmap(history: InvestHistory, mode: ChangeMode, convert: (valueBase: string, date: string) => string, latestDate: string, period: WeeklyPeriod): Heatmap {
  const series = investHeatmapSeries(history)
  const full = buildHeatmap(series, mode, convert, latestDate, period)
  const total = series[0].weeks
  const first = full.dates[0]
  const index = total.findIndex((w) => w.date === first)
  const from = index > 0 ? total[index - 1].date : first
  const hasValue = (key: string) => series.find((s) => s.key === key)!.weeks.some((w) => from !== undefined && w.date >= from && w.value !== undefined && !isZero(w.value))
  return { ...full, rows: full.rows.filter((r) => r.kind !== 'asset' || hasValue(r.key)) }
}
