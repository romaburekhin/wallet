// The chance of return on a receivable: net worth counts only that share of the amount owed (see docs/api-contract.md).
// `return_pct` is a whole number 0..100; the server computes `value_base` with it. These helpers cover what the page shows
// beside the server's numbers, in exact decimals.

import type { components } from '@/api/schema'
import { decimalMul, divideDecimal } from '@/lib/money'

type Item = components['schemas']['SnapshotItemRead']

export const RETURN_PCT_HINT = 'How likely you are to get this back. Net worth counts this share.'
export const RETURN_PCT_ERROR = 'Return % must be a whole number from 0 to 100.'

/** What was typed, as a share: empty means 100; null when it is not a whole number from 0 to 100. */
export function parseReturnPct(text: string): number | null {
  const t = text.trim()
  if (t === '') return 100
  if (!/^\d+$/.test(t)) return null
  const value = Number(t) // a small whole number, not money
  return value <= 100 ? value : null
}

/** The full amount owed in RUB, whatever the share: value_ccy x fx_rate, rounded half up to the kopeck like value_base. */
export const owedBase = (item: Item): string => divideDecimal(decimalMul(item.value_ccy, item.fx_rate), '1', 2)

/** The expected amount in the row's own currency: value_ccy x return_pct / 100, exact. */
export const expectedCcy = (item: Item): string => decimalMul(item.value_ccy, decimalMul(String(item.return_pct), '0.01'))
