// Helpers of the interest-received screens: dates of a plan month, the RUB value of a payout, rate text.
import { decimalMul, divideDecimal, formatMoney } from './money'
import { plainDecimal } from './numberInput'

/** A payout's amount in its own currency: 2 decimals, or up to 4 when the amount has them ("¥10.1234", never "¥10.12"). */
export function formatAmount(amount: string, ccy: string): string {
  const used = (plainDecimal(amount).split('.')[1] ?? '').length
  return formatMoney(amount, ccy, { digits: Math.min(4, Math.max(2, used)) })
}

/** "November 2026" (English, UTC so the browser's time zone never moves the month). */
export function monthTitle(year: number, month: number): string {
  const name = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)))
  return `${name} ${year}`
}

const pad = (n: number) => String(n).padStart(2, '0')

/** The first day of a plan month, "2026-11-01". */
export function monthStart(year: number, month: number): string {
  return `${year}-${pad(month)}-01`
}

/** The last day of a plan month, "2026-11-30". */
export function monthEnd(year: number, month: number): string {
  return `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`
}

/** A new payout's date: today when it falls in the month, otherwise the month's last day. */
export function defaultEntryDate(year: number, month: number, today: string): string {
  return today >= monthStart(year, month) && today <= monthEnd(year, month) ? today : monthEnd(year, month)
}

/**
 * What a payout is worth in the base currency: amount x rate, rounded half up to 4 places like the server does.
 * Only the base currency has no rate (`rate` null: the amount itself).
 */
export function valueInBase(amount: string, rate: string | null): string {
  return rate === null ? amount : divideDecimal(decimalMul(amount, rate), '1', 4)
}
