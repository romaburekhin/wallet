import { isTotalRow } from '@/lib/classPeriodsSort'
import { PERIOD_KEYS, type PeriodKey, type PeriodRow } from '@/lib/classPeriods'

/** The longest bar, in px; the column's biggest class change gets it. */
export const BAR_MAX = 40
/** The shortest bar, in px, so a tiny change still shows. */
export const BAR_MIN = 4

/**
 * The scale of each period column: the largest absolute class change in it. The total row is left out (it is the sum, so it
 * would shrink every class bar) and so are asset rows (they are parts of a class); both are drawn on the same scale.
 */
export function barScale(rows: readonly PeriodRow[]): Record<PeriodKey, number> {
  const classes = rows.filter((r) => !isTotalRow(r))
  return Object.fromEntries(
    PERIOD_KEYS.map((k) => [k, Math.max(0, ...classes.map((r) => (r.cells[k].kind === 'value' ? Math.abs(Number(r.cells[k].delta)) : 0)).filter(Number.isFinite))]),
  ) as Record<PeriodKey, number>
}

/** Bar length in px from the change amount against the column's scale: proportional, at least BAR_MIN, at most BAR_MAX. */
export function barWidth(delta: string, scale: number): number {
  const n = Math.abs(Number(delta))
  if (!Number.isFinite(n) || scale <= 0) return BAR_MIN
  return Math.min(BAR_MAX, Math.max(BAR_MIN, Math.round((BAR_MAX * n) / scale)))
}
