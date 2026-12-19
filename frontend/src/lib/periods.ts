/** Baselines for the month, 3-month, 6-month and year-to-date deltas. ISO strings and integer math only: no Date, so no timezone drift. */

export type Period = 'month' | 'm3' | 'm6' | 'ytd'

const MONTHS_BACK: Record<Exclude<Period, 'ytd'>, number> = { month: 1, m3: 3, m6: 6 }

interface Final {
  date: string // YYYY-MM-DD
}

const pad = (n: number, width: number) => String(n).padStart(width, '0')
const iso = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/** The same day `n` calendar months earlier, clamped to the end of that month (2026-03-31 minus 1 gives 2026-02-28). */
export function monthsBefore(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const index = y * 12 + (m - 1) - n
  const year = Math.floor(index / 12)
  const month = (index % 12) + 1
  return iso(year, month, Math.min(d, daysInMonth(year, month)))
}

/** The same day one calendar month earlier, with the month-end clamp. */
export function oneMonthBefore(date: string): string {
  return monthsBefore(date, 1)
}

/** The newest final on or before the period's target date, or undefined when the history does not reach back that far. */
export function periodBaseline<T extends Final>(finals: T[], latestDate: string, period: Period): T | undefined {
  const target = period === 'ytd' ? iso(Number(latestDate.slice(0, 4)) - 1, 12, 31) : monthsBefore(latestDate, MONTHS_BACK[period])
  let best: T | undefined
  for (const s of finals) {
    if (s.date <= target && (!best || s.date > best.date)) best = s
  }
  return best
}
