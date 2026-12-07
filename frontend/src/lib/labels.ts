import type { components } from '@/api/schema'
import { addDays } from './dates'
import { formatMonthDay } from './money'

export type AssetClass = components['schemas']['AssetClass']
export type SnapshotSource = components['schemas']['SnapshotSource']

// Display order = order in the stacked chart, the check-in table and the review tables.
// Receivables and liabilities follow deposits (money in or out of reach, no market price); priced classes come last.
// Record<> keeps it exhaustive: a new enum value in the contract breaks the build here.
export const ASSET_CLASS_LABEL: Record<AssetClass, string> = {
  bank_cash: 'Bank accounts',
  cash: 'Cash',
  deposit: 'Deposits',
  receivable: 'Receivables',
  liability: 'Liabilities',
  share: 'Shares',
  bond: 'Bonds',
  fund: 'Funds',
  crypto: 'Crypto',
}

export const ASSET_CLASS_ORDER = Object.keys(ASSET_CLASS_LABEL) as AssetClass[]

/** Classes that are stacked as assets (liabilities are shown separately). */
export const ASSET_ONLY_CLASSES = ASSET_CLASS_ORDER.filter((c) => c !== 'liability')

/** Palette slot (1-9) per class. Pinned, so reordering the display order never recolours a class. */
const ASSET_CLASS_PALETTE_SLOT: Record<AssetClass, number> = {
  bank_cash: 1,
  cash: 2,
  deposit: 3,
  share: 4,
  bond: 5,
  fund: 6,
  crypto: 7,
  receivable: 8,
  liability: 9,
}

/** CSS color of a class: its pinned slot in the 9-color chart palette. */
export function assetClassColor(c: AssetClass): string {
  return `var(--chart-${ASSET_CLASS_PALETTE_SLOT[c]})`
}

/** Classes edited as quantity x price; every other class is edited as a balance. */
export const PRICED_CLASSES: AssetClass[] = ['share', 'bond', 'fund', 'crypto']

export const PRICE_SOURCE_LABEL: Record<components['schemas']['PriceSource'], string> = {
  moex: 'MOEX',
  coingecko: 'CoinGecko',
  yahoo: 'Yahoo Finance',
  manual: 'Manual',
}

/** The small label under a price in the check-in table. The three market sources add the quote's date ("MOEX · Nov 19"). */
export const PRICE_ORIGIN_LABEL: Record<components['schemas']['PriceOrigin'], string> = {
  moex: 'MOEX',
  coingecko: 'CoinGecko',
  yahoo: 'Yahoo',
  face_value: 'face value',
  carried: 'last week',
  manual: 'manual',
}

const DATED_ORIGINS: components['schemas']['PriceOrigin'][] = ['moex', 'coingecko', 'yahoo']

/**
 * The label under a price: "MOEX", "face value", "last week", "manual"; null for a row without an origin (imported weeks, balances).
 * A market source adds " · Nov 19" only when its quote is more than 3 days older than the week (or always with `full`).
 */
export function priceOriginText(
  origin: components['schemas']['PriceOrigin'] | null,
  priceDate: string | null,
  snapshotDate?: string,
  full = false,
): string | null {
  if (origin === null) return null
  const stale = priceDate !== null && snapshotDate !== undefined && addDays(priceDate, 3) < snapshotDate
  const dated = DATED_ORIGINS.includes(origin) && priceDate !== null && (full || stale)
  return dated ? `${PRICE_ORIGIN_LABEL[origin]} · ${formatMonthDay(priceDate)}` : PRICE_ORIGIN_LABEL[origin]
}

export const SOURCE_LABEL: Record<SnapshotSource, string> = {
  legacy_import: 'spreadsheet',
  app: 'app',
}

export const FX_SOURCE_LABEL: Record<components['schemas']['FxSource'], string> = {
  cbr: 'CBR',
  manual: 'manual',
  legacy_import: 'spreadsheet',
}

/** Classes whose position carries a bank (institution) in the check-in table and the form. */
export const NO_BANK_CLASSES: AssetClass[] = ['cash', 'receivable', 'liability']
