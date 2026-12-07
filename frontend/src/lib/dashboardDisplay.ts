import type { DisplayCcy } from '@/lib/displayCurrency'

export const SYMBOL: Record<DisplayCcy, string> = { RUB: '₽', USD: '$', EUR: '€' }

/** How every amount on the dashboard is shown: the currency and the per-week conversion (identity for RUB). */
export interface Display {
  ccy: DisplayCcy
  convert: (valueBase: string, date: string) => string
  /** Whether the date has a rate to convert at (always true for RUB). */
  hasRate: (date: string) => boolean
  /** Weeks converted with a neighbouring date's rate: week date to the date of the rate used. */
  approx: Record<string, string>
}

export const RUB_DISPLAY: Display = { ccy: 'RUB', convert: (v) => v, hasRate: () => true, approx: {} }

/** Currency or percent, the units of the chart cards. */
export type Mode = 'amount' | 'percent'
