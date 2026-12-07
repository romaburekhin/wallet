// The investment portfolio's share of net worth, for the Invest hero. Always computed from base-currency values, so
// the display currency cannot skew it.
import type { components } from '@/api/schema'
import { compareDecimal, decimalSub, percentOf } from '@/lib/money'

type InvestPoint = components['schemas']['InvestPortfolioPoint']
type Summary = components['schemas']['SnapshotSummary']

/** Share of net worth, in percent with 8 fraction digits, so a pp difference is exact enough to round correctly, at each requested date; a date with no share is left out. */
export function investShares(points: readonly InvestPoint[], summaries: readonly Summary[], dates: readonly string[]): Map<string, string> {
  const finals = summaries.filter((s) => s.status === 'final').sort((a, b) => b.date.localeCompare(a.date))
  const out = new Map<string, string>()
  for (const date of dates) {
    const point = points.find((p) => p.date === date)
    // A manual point has no snapshot of its own: use the latest final snapshot on or before its date.
    const snapshot = finals.find((s) => s.date <= date)
    if (!point || !snapshot) continue
    const netWorth = snapshot.totals.net_worth_base
    if (compareDecimal(netWorth, '0') <= 0) continue
    out.set(date, percentOf(point.value_base, netWorth, 8))
  }
  return out
}

/** Change of the share in percentage points ("0.4"); undefined when either share is missing. */
export function shareChange(latest: string | undefined, baseline: string | undefined): string | undefined {
  if (latest === undefined || baseline === undefined) return undefined
  return decimalSub(latest, baseline)
}
