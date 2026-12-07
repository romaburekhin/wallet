import type { components } from '@/api/schema'
import { ASSET_CLASS_ORDER, type AssetClass } from '@/lib/labels'
import { compareDecimal, decimalSum, isZero, percentOf, toPlotNumber } from '@/lib/money'

type Point = components['schemas']['AssetClassHistoryPoint']

/** One chart row: the date and, per class, a plain number for the chart geometry (liabilities stay negative). */
export type ClassRow = { date: string } & Partial<Record<AssetClass, number>>

/**
 * Maps the per-class history to chart rows, oldest first (sorted here, the API order is not relied on).
 * A class with no row in a week counts as zero for that week. Liabilities keep their negative sign: the chart
 * draws them as their own series below zero, never stacked with the assets.
 */
export function classRows(points: readonly Point[], convert?: (valueBase: string, date: string) => string): ClassRow[] {
  return [...points]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((p) => {
      const row: ClassRow = { date: p.date }
      for (const c of ASSET_CLASS_ORDER) row[c] = 0
      for (const t of p.by_asset_class) {
        const n = toPlotNumber(convert ? convert(t.value_base, p.date) : t.value_base)
        // Liabilities are stored negative; a positive one would be drawn above zero, so force the sign.
        row[t.asset_class] = t.asset_class === 'liability' ? -Math.abs(n) : n
      }
      return row
    })
}

/** Classes that have a non-zero value in at least one week, in display order (what the legend lists). */
export function classesInUse(rows: readonly ClassRow[], order: readonly AssetClass[] = ASSET_CLASS_ORDER): AssetClass[] {
  return order.filter((c) => rows.some((r) => (r[c] ?? 0) !== 0))
}

/** The single-line series of one isolated class. */
export function isolateClass(rows: readonly ClassRow[], cls: AssetClass): { date: string; value: number }[] {
  return rows.map((r) => ({ date: r.date, value: r[cls] ?? 0 }))
}

/** Clicking the isolated class again goes back to the full chart. */
export function toggleIsolated(current: AssetClass | null, clicked: string): AssetClass | null {
  const cls = ASSET_CLASS_ORDER.find((c) => c === clicked)
  if (!cls) return current
  return current === cls ? null : cls
}

/** The part of a class's value drawn above zero (in the asset stack). */
export function positivePart(row: ClassRow, cls: AssetClass): number {
  return cls === 'liability' ? 0 : Math.max(0, row[cls] ?? 0)
}

/** The part drawn below zero (in the negative stack): liabilities, and an overdrawn or negative asset class. */
export function negativePart(row: ClassRow, cls: AssetClass): number {
  return Math.min(0, row[cls] ?? 0)
}

/**
 * Series of the negative stack, in drawing order: asset classes that go negative somewhere (display order), then
 * liabilities last. Liabilities are no longer last in the display order, so they are appended explicitly.
 */
export function negativeSeries(rows: readonly ClassRow[], order: readonly AssetClass[] = ASSET_CLASS_ORDER): AssetClass[] {
  return [...order.filter((c) => c !== 'liability' && rows.some((r) => negativePart(r, c) < 0)), 'liability']
}

/** Series of the asset stack: every class except liabilities. */
export function positiveSeries(order: readonly AssetClass[] = ASSET_CLASS_ORDER): AssetClass[] {
  return order.filter((c) => c !== 'liability')
}

/**
 * Chart rows for the percent view: each asset class's share of total assets (exact decimal math, 4 fraction digits,
 * only the final number goes to the chart). Liabilities and negative classes are left out of the numerator and the denominator. A week with
 * no assets is all zeros. Oldest first.
 */
export function shareRows(points: readonly Point[]): ClassRow[] {
  return [...points]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((p) => {
      const row: ClassRow = { date: p.date }
      for (const c of ASSET_CLASS_ORDER) row[c] = 0
      const assets = p.by_asset_class.filter((t) => t.asset_class !== 'liability')
      // Same rule as the breakdown bars: the whole is the sum of the positive classes; a negative class is left out.
      const positive = assets.filter((t) => compareDecimal(t.value_base, '0') > 0)
      const total = decimalSum(positive.map((t) => t.value_base))
      for (const t of positive) row[t.asset_class] = toPlotNumber(percentOf(t.value_base, total, 4))
      return row
    })
}

/** True when some week has a non-liability class below zero (the percent view leaves it out). */
export function hasNegativeAssetClass(points: readonly Point[]): boolean {
  return points.some((p) => p.by_asset_class.some((t) => t.asset_class !== 'liability' && compareDecimal(t.value_base, '0') < 0))
}

/** Classes shown in the percent view: those with a non-zero share somewhere (liabilities never). */
export function shareClassesInUse(rows: readonly ClassRow[], order: readonly AssetClass[] = ASSET_CLASS_ORDER): AssetClass[] {
  return classesInUse(rows, order).filter((c) => c !== 'liability')
}

/** Tooltip rows from the largest value to the smallest (a negative liability ends up last); zero rows are dropped. */
export function sortTipItems<T extends { value?: number | string }>(payload: readonly T[]): T[] {
  return payload.filter((p) => p.value != null && Number(p.value) !== 0).sort((a, b) => Number(b.value) - Number(a.value))
}

/**
 * Every asset class in display order for the charts: the classes with a value in the latest final week, largest first
 * (exact decimal comparison, ties keep the label order); then the classes without a value that week, in label order;
 * liabilities always last. Colours are pinned per class, so the order never recolours anything.
 */
export function classesByLatestValue(points: readonly Point[]): AssetClass[] {
  const latest = points.reduce<Point | undefined>((best, p) => (!best || p.date > best.date ? p : best), undefined)
  const value = new Map((latest?.by_asset_class ?? []).map((t) => [t.asset_class, t.value_base]))
  const present = ASSET_CLASS_ORDER.filter((c) => c !== 'liability' && value.has(c) && !isZero(value.get(c)!))
    .map((c, index) => ({ c, index }))
    .sort((a, b) => compareDecimal(value.get(b.c)!, value.get(a.c)!) || a.index - b.index)
    .map((x) => x.c)
  const absent = ASSET_CLASS_ORDER.filter((c) => c !== 'liability' && !present.includes(c))
  return [...present, ...absent, 'liability']
}
