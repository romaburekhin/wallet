import type { components } from '@/api/schema'
import type { BreakdownItem } from '@/components/BreakdownBars'
import { ASSET_CLASS_LABEL, ASSET_ONLY_CLASSES, assetClassColor } from '@/lib/labels'
import { compareDecimal, decimalSum, formatMoney, isZero } from '@/lib/money'
import { expectedCcy } from '@/lib/returnPct'

type Detail = components['schemas']['SnapshotDetail']

/**
 * Sorts rows by base-currency value, largest first. Negative buckets (liabilities, an overdrawn currency) end
 * up at the bottom, themselves largest first (closest to zero first). Exact decimal comparison, stable on ties.
 * The API order is never relied on.
 */
export function sortByValueDesc<T>(rows: readonly T[], valueOf: (row: T) => string): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => compareDecimal(valueOf(b.row), valueOf(a.row)) || a.index - b.index)
    .map((x) => x.row)
}

/** Asset classes without liabilities. */
function classItems(detail: Detail, convert: (v: string) => string = (v) => v): BreakdownItem[] {
  return sortByValueDesc(detail.by_asset_class, (c) => c.value_base)
    .filter((c) => (ASSET_ONLY_CLASSES as string[]).includes(c.asset_class))
    .map((c) => ({
      key: c.asset_class,
      label: ASSET_CLASS_LABEL[c.asset_class],
      value: convert(c.value_base),
      color: assetClassColor(c.asset_class),
    }))
}

/** The dashboard breakdown: assets with shares, then liabilities (amounts only), then the net worth total. */
export interface Breakdown {
  /**
   * Asset buckets, largest first. Percents and bars are computed over the positive buckets only (their sum is the
   * base, so they add up to 100%). A bucket below zero is flagged `overdrawn`: red, no bar, no percent, and it is
   * left out of the base.
   */
  assets: BreakdownItem[]
  /** Liability rows (negative amounts, no bar, no percent). Empty when there are no liabilities. */
  liabilities: BreakdownItem[]
  /** Net worth in the display currency: the snapshot total, the same number as the hero. */
  netWorth: string
}

export const markOverdrawn = (item: BreakdownItem): BreakdownItem => (compareDecimal(item.value, '0') < 0 ? { ...item, overdrawn: true } : item)

/** By asset class: every class but liabilities on top, one Liabilities row below. */
export function classBreakdown(detail: Detail, convert: (v: string) => string = (v) => v): Breakdown {
  const liability = detail.by_asset_class.find((c) => c.asset_class === 'liability')
  return {
    assets: classItems(detail, convert).map(markOverdrawn),
    liabilities:
      liability && !isZero(liability.value_base)
        ? [{ key: 'liability', label: ASSET_CLASS_LABEL.liability, value: convert(liability.value_base), color: assetClassColor('liability') }]
        : [],
    netWorth: convert(detail.totals.net_worth_base),
  }
}

/**
 * By currency, split by asset class (not by the sign of an item): liability items of a currency form its liabilities
 * row, everything else its assets bucket. An overdrawn bank account therefore stays in its currency's assets bucket.
 * Sums are exact decimals of the items; the native-currency note is the sum of `value_ccy`,
 * a receivable counted with its return share so the note matches the RUB value.
 */
export function currencyBreakdown(detail: Detail, convert: (v: string) => string = (v) => v): Breakdown {
  const bucket = (isLiability: boolean) => {
    const byCcy = new Map<string, Detail['items']>()
    for (const it of detail.items) {
      if ((it.asset_class === 'liability') !== isLiability) continue
      byCcy.set(it.ccy, [...(byCcy.get(it.ccy) ?? []), it])
    }
    return [...byCcy].map(([ccy, items]) => ({
      ccy,
      base: decimalSum(items.map((i) => i.value_base)),
      native: decimalSum(items.map(expectedCcy)),
    }))
  }
  const row = (b: { ccy: string; base: string; native: string }, color: string): BreakdownItem => ({
    key: b.ccy,
    label: b.ccy,
    value: convert(b.base),
    color,
    note: b.ccy === 'RUB' ? undefined : formatMoney(b.native, b.ccy, { digits: 0 }),
  })
  const assets = sortByValueDesc(bucket(false).filter((b) => !isZero(b.base)), (b) => b.base).map((b, i) => markOverdrawn(row(b, `var(--chart-${(i % 9) + 1})`)))
  // Largest liability first (the most negative on top).
  const liabilities = sortByValueDesc(bucket(true).filter((b) => !isZero(b.base)), (b) => b.base)
    .reverse()
    .map((b) => row(b, 'var(--negative)'))
  return { assets, liabilities, netWorth: convert(detail.totals.net_worth_base) }
}
