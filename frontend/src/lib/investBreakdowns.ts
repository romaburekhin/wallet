// The two breakdown cards of the dashboard's Invest mode, for the latest position-level week.
import type { BreakdownItem } from '@/components/BreakdownBars'
import { markOverdrawn, sortByValueDesc, type Breakdown } from '@/lib/breakdowns'
import { assetLabel, assetTitle, investClassPoints, latestAssetValues, weekTotal, weeksOldestFirst, type InvestHistory } from '@/lib/investAssets'
import { ASSET_CLASS_LABEL, assetClassColor } from '@/lib/labels'
import { compareDecimal, decimalSum, isZero } from '@/lib/money'

/** Cards show the top rows first and the rest behind "Show all". */
export const TOP_ASSETS = 10

/**
 * By asset class, for the newest week: invest classes largest first with their shares, a Liabilities row if the portfolio
 * holds one, and the invest total (the "net worth" of the card). Values are converted at that week's date. Undefined
 * when there is no week.
 */
export function investClassBreakdown(history: InvestHistory, convert: (valueBase: string, date: string) => string): (Breakdown & { date: string }) | undefined {
  const latest = investClassPoints(history).pop()
  const week = weeksOldestFirst(history).pop()
  if (!latest || !week) return undefined
  const conv = (v: string) => convert(v, latest.date)
  const rows = latest.by_asset_class.filter((c) => !isZero(c.value_base))
  const item = (c: (typeof rows)[number]): BreakdownItem => ({ key: c.asset_class, label: ASSET_CLASS_LABEL[c.asset_class], value: conv(c.value_base), color: assetClassColor(c.asset_class) })
  return {
    date: latest.date,
    assets: sortByValueDesc(rows.filter((c) => c.asset_class !== 'liability'), (c) => c.value_base).map(item).map(markOverdrawn),
    liabilities: rows.filter((c) => c.asset_class === 'liability').map(item),
    netWorth: conv(weekTotal(week)),
  }
}

export interface AssetBreakdown {
  date: string
  /** Every asset with a value in the newest week, largest first and a negative one below the positives (flagged overdrawn, no bar, no percent), coloured by its class. */
  items: BreakdownItem[]
  /** The sum of the positive items: the denominator of the shares, so they stay shares of the positive total when only the top is shown. */
  whole: string
  /** The invest total in the display currency. */
  total: string
}

/** By asset, for the newest week: each asset's value in the display currency (converted at that week's date). */
export function assetBreakdown(history: InvestHistory, convert: (valueBase: string, date: string) => string): AssetBreakdown | undefined {
  const latest = latestAssetValues(history)
  if (!latest) return undefined
  const conv = (v: string) => convert(v, latest.date)
  const items = latest.items.map(({ asset, value }): BreakdownItem => ({ key: asset.key, label: assetLabel(asset), title: assetTitle(asset), value: conv(value), color: assetClassColor(asset.asset_class) })).map(markOverdrawn)
  return { date: latest.date, items, whole: decimalSum(items.filter((i) => compareDecimal(i.value, '0') > 0).map((i) => i.value)), total: conv(latest.total) }
}
