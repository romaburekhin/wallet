// "Changes by asset class" in the dashboard's Invest mode: class rows that expand into their assets.
import { periodCell, type PeriodCell, type PeriodKey, type PeriodRow } from '@/lib/classPeriods'
import { assetLabel, assetTitle, assetWeeks, classGroups, totalWeeks, weekTotal, weeksOldestFirst, type InvestHistory, type InvestWeek } from '@/lib/investAssets'
import { ASSET_CLASS_LABEL, type AssetClass } from '@/lib/labels'
import { isZero } from '@/lib/money'
import { periodBaseline } from '@/lib/periods'
import type { WeekValue } from '@/lib/weeklyChanges'

/**
 * The rows of the Invest "Changes by asset class" table: one per class (largest first), each with its assets as children,
 * then the Invest portfolio total. The latest week is the newest position-level week; Week is the one before it, Month and
 * YTD use the same `periodBaseline` rule as the hero, over the position-level weeks. A period with no such week is "none".
 * Each value is converted at its own week's date and then subtracted. A class or asset that is zero or absent in the
 * latest week and at every baseline has no row.
 */
export function investPeriods(history: InvestHistory, convert: (valueBase: string, date: string) => string): PeriodRow[] {
  const weeks = weeksOldestFirst(history)
  const latest = weeks[weeks.length - 1]
  if (!latest) return []
  const dates = weeks.map((w) => ({ date: w.date }))
  const baselines: Record<PeriodKey, string | undefined> = {
    week: weeks[weeks.length - 2]?.date,
    month: periodBaseline(dates, latest.date, 'month')?.date,
    ytd: periodBaseline(dates, latest.date, 'ytd')?.date,
  }
  const shown: InvestWeek[] = [latest, ...Object.values(baselines).map((d) => weeks.find((w) => w.date === d))].filter((w): w is InvestWeek => w !== undefined)
  const cellsFor = (series: readonly WeekValue[], cls?: AssetClass): Record<PeriodKey, PeriodCell> => ({
    week: periodCell(series, baselines.week, latest.date, convert, cls),
    month: periodCell(series, baselines.month, latest.date, convert, cls),
    ytd: periodCell(series, baselines.ytd, latest.date, convert, cls),
  })
  const valueAt = (series: readonly WeekValue[], date: string) => series.find((w) => w.date === date)?.value
  const usedIn = (series: readonly WeekValue[]) => shown.some((w) => {
    const v = valueAt(series, w.date)
    return v !== undefined && !isZero(v)
  })
  const rows = classGroups(history)
    .filter((g) => usedIn(g.weeks) || g.assets.some((a) => usedIn(assetWeeks(history, a.key))))
    .map((g): PeriodRow => ({
      key: g.cls,
      label: ASSET_CLASS_LABEL[g.cls],
      // A class is the sum of its assets, so it always equals the rows under it.
      value: convert(valueAt(g.weeks, latest.date) ?? '0', latest.date),
      cells: cellsFor(g.weeks, g.cls),
      children: g.assets
        .map((a) => ({ a, weeks: assetWeeks(history, a.key) }))
        .filter((x) => usedIn(x.weeks))
        .map(({ a, weeks: series }): PeriodRow => ({
          key: a.key,
          label: assetLabel(a),
          title: assetTitle(a),
          groupLabel: ASSET_CLASS_LABEL[g.cls],
          value: convert(valueAt(series, latest.date) ?? '0', latest.date),
          cells: cellsFor(series),
        })),
    }))
  const total: PeriodRow = { key: 'invest', isTotal: true, label: 'Invest portfolio', value: convert(weekTotal(latest), latest.date), cells: cellsFor(totalWeeks(history)) }
  return [...rows, total]
}
