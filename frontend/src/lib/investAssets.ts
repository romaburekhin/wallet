// The dashboard's Invest mode: everything is derived from GET /api/history/invest-by-asset (base currency, per asset and
// week). Class totals, weekly series and the class/asset ordering live here; the cards only render.
import type { components } from '@/api/schema'
import { sortByValueDesc } from '@/lib/breakdowns'
import { ASSET_CLASS_ORDER, type AssetClass } from '@/lib/labels'
import { decimalSum, isZero } from '@/lib/money'
import type { WeekValue } from '@/lib/weeklyChanges'

export type InvestHistory = components['schemas']['InvestAssetHistory']
export type InvestAsset = components['schemas']['InvestAsset']
export type InvestWeek = components['schemas']['InvestAssetWeek']
type ClassPoint = components['schemas']['AssetClassHistoryPoint']

/** Row label of an asset: its name (a ticker can be an ISIN). */
export function assetLabel(asset: InvestAsset): string {
  return asset.name
}

/** Tooltip of an asset label: the name, with the ticker when it differs from the name. */
export function assetTitle(asset: InvestAsset): string {
  return asset.ticker && asset.ticker !== asset.name ? `${asset.name} (${asset.ticker})` : asset.name
}

/** The weeks oldest first, whatever order the API used. */
export function weeksOldestFirst(history: InvestHistory): InvestWeek[] {
  return [...history.weeks].sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * The history without the weeks that have no rate to convert at: an invest card never shows a base-currency value as if it
 * were converted. `hasRate` is true for every date in RUB.
 */
export function withRates(history: InvestHistory, hasRate: (date: string) => boolean): InvestHistory {
  return history.weeks.every((w) => hasRate(w.date)) ? history : { ...history, weeks: history.weeks.filter((w) => hasRate(w.date)) }
}

// A week's rows summed per asset key, built once per week object (the derivations ask for it many times).
const valuesCache = new WeakMap<InvestWeek, Map<string, string>>()

function valuesOf(week: InvestWeek): Map<string, string> {
  let values = valuesCache.get(week)
  if (!values) {
    const rows = new Map<string, string[]>()
    for (const a of week.assets) rows.set(a.key, [...(rows.get(a.key) ?? []), a.value_base])
    values = new Map([...rows].map(([key, list]) => [key, list.length === 1 ? list[0] : decimalSum(list)]))
    valuesCache.set(week, values)
  }
  return values
}

/** An asset's value in a week (all its rows summed); undefined when the week has no row for it. */
export function assetValueIn(week: InvestWeek, key: string): string | undefined {
  return valuesOf(week).get(key)
}

/** The whole invest portfolio in a week; zero for a week with nothing flagged. */
export function weekTotal(week: InvestWeek): string {
  return decimalSum(week.assets.map((a) => a.value_base))
}

/** One asset over the weeks, oldest first; a week without a row for it has no value (it counts as 0 in amount mode). */
export function assetWeeks(history: InvestHistory, key: string): WeekValue[] {
  return weeksOldestFirst(history).map((w) => ({ date: w.date, value: assetValueIn(w, key), netted: false }))
}

/** The invest total over the weeks, oldest first. */
export function totalWeeks(history: InvestHistory): WeekValue[] {
  return weeksOldestFirst(history).map((w) => ({ date: w.date, value: weekTotal(w), netted: false }))
}

/** The sum of several series week by week: a week where none of them has a value has none. */
export function sumWeeks(series: readonly (readonly WeekValue[])[], dates: readonly string[]): WeekValue[] {
  return dates.map((date, i) => {
    const values = series.map((s) => s[i]?.value).filter((v): v is string => v !== undefined)
    return { date, value: values.length ? decimalSum(values) : undefined, netted: false }
  })
}

/**
 * The per-class history of the investment portfolio in the shape of GET /api/history/by-asset-class, so the class charts
 * and the By asset class card run on it unchanged. A class is the class each row was saved with in that week; rows of one
 * class are summed.
 */
export function investClassPoints(history: InvestHistory): ClassPoint[] {
  return weeksOldestFirst(history).map((w) => {
    const byClass = new Map<AssetClass, string[]>()
    for (const a of w.assets) byClass.set(a.asset_class, [...(byClass.get(a.asset_class) ?? []), a.value_base])
    return { snapshot_id: w.snapshot_id, date: w.date, by_asset_class: [...byClass].map(([asset_class, values]) => ({ asset_class, value_base: decimalSum(values) })) }
  })
}

/** One class with its assets, largest first in the latest week, and its weekly sum. */
export interface ClassGroup {
  cls: AssetClass
  assets: InvestAsset[]
  /** The class over the weeks: the sum of its assets' series, so a class always equals the sum of what is under it. */
  weeks: WeekValue[]
}

/**
 * The classes of the grouped views (the Changes by asset class card). An asset belongs to its current class in every
 * week, so a class equals the sum of its assets even when a row was saved with another class in an older week. Classes are
 * largest first by that sum in the latest week (ties in label order, liabilities last); assets largest first in the latest
 * week, ties by name. A class with no assets is left out.
 */
export function classGroups(history: InvestHistory): ClassGroup[] {
  const weeks = weeksOldestFirst(history)
  const dates = weeks.map((w) => w.date)
  const latest = weeks[weeks.length - 1]
  const latestValue = (key: string) => (latest ? (assetValueIn(latest, key) ?? '0') : '0')
  const groups = ASSET_CLASS_ORDER.map((cls): ClassGroup => {
    const assets = sortByValueDesc(
      history.assets.filter((a) => a.asset_class === cls).sort((a, b) => assetLabel(a).localeCompare(assetLabel(b))),
      (a) => latestValue(a.key),
    )
    return { cls, assets, weeks: sumWeeks(assets.map((a) => assetWeeks(history, a.key)), dates) }
  }).filter((g) => g.assets.length > 0)
  const latestSum = (g: ClassGroup) => g.weeks[g.weeks.length - 1]?.value ?? '0'
  const inOrder = sortByValueDesc(groups.filter((g) => g.cls !== 'liability'), latestSum)
  return [...inOrder, ...groups.filter((g) => g.cls === 'liability')]
}

/** One bar of the "By asset" card: an asset with its value in the latest week (base currency). */
export interface AssetValue {
  asset: InvestAsset
  value: string
}

/** Assets with a non-zero value in the latest week, largest first, a negative one last (ties by name). Undefined without a week. */
export function latestAssetValues(history: InvestHistory): { date: string; items: AssetValue[]; total: string } | undefined {
  const latest = weeksOldestFirst(history).pop()
  if (!latest) return undefined
  const items = history.assets
    .map((asset) => ({ asset, value: assetValueIn(latest, asset.key) }))
    .filter((x): x is AssetValue => x.value !== undefined && !isZero(x.value))
    .sort((a, b) => assetLabel(a.asset).localeCompare(assetLabel(b.asset)))
  return { date: latest.date, items: sortByValueDesc(items, (x) => x.value), total: weekTotal(latest) }
}
