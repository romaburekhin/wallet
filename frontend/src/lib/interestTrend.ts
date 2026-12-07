import { MONTH_LABELS } from '@/lib/plan'

export interface InterestTrendPoint {
  month: number
  label: string
  /** Interest received in the month (null: no entries); the check-in month is month to date. */
  actual: string | null
  /** The plan's interest for the month, or null without a plan. */
  plan: string | null
  /** The check-in month: still going on. */
  partial: boolean
}

/**
 * The months of the check-in year from the first one with interest received (or January when there is none yet) up
 * to the check-in month, with the actual and planned interest. `monthTotals` and `planInterest` are indexed January first.
 */
export function interestTrendPoints(monthTotals: readonly (string | null)[], planInterest: readonly string[] | undefined, month: number): InterestTrendPoint[] {
  const first = monthTotals.findIndex((v) => v !== null)
  const start = first === -1 || first + 1 > month ? 1 : first + 1
  const points: InterestTrendPoint[] = []
  for (let m = start; m <= month; m++) {
    points.push({ month: m, label: MONTH_LABELS[m - 1], actual: monthTotals[m - 1] ?? null, plan: planInterest?.[m - 1] ?? null, partial: m === month })
  }
  return points
}
