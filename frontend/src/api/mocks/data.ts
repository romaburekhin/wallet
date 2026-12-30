// FAKE data, realistic in shape. Types come from the generated schema so a contract change breaks the build.
// Everything is deterministic (seeded PRNG) so charts look the same on every reload.
import type { components } from '../schema'

type S = components['schemas']
type AssetClass = S['AssetClass']

export const MOCK_CURRENCIES: S['CurrencyRead'][] = [
  { code: 'RUB', name: 'Russian ruble', is_base: true },
  { code: 'USD', name: 'US dollar', is_base: false },
  { code: 'EUR', name: 'Euro', is_base: false },
  { code: 'CNY', name: 'Chinese yuan', is_base: false },
  { code: 'RSD', name: 'Serbian dinar', is_base: false },
  { code: 'CAD', name: 'Canadian dollar', is_base: false },
]

/** Stored fields only: `next_date` and `next_date_kind` are computed on read, as on the server. */
export const MOCK_INSTRUMENTS: S['InstrumentRead'][] = [
  { id: 1, asset_class: 'share', ticker: 'LBNK', isin: 'RU0009029540', name: 'Large Bank', ccy: 'RUB', price_source: 'moex', face_value: null, external_id: 'LBNK', dates_manual: false },
  { id: 2, asset_class: 'share', ticker: 'SRCH', isin: 'NL0009805522', name: 'Search Corp', ccy: 'RUB', price_source: 'moex', face_value: null, external_id: 'SRCH', dates_manual: false },
  { id: 3, asset_class: 'bond', ticker: 'GOVB2038', isin: 'RU000A1038V6', name: 'Government bond 2038', ccy: 'RUB', price_source: 'moex', face_value: '1000.0000', external_id: 'GOVB38', maturity_date: '2034-03-07', put_date: '2027-03-17', dates_manual: false },
  { id: 4, asset_class: 'bond', ticker: 'EUROBOND-27', isin: null, name: 'Corporate eurobond 2027', ccy: 'USD', price_source: 'manual', face_value: '100.0000', external_id: null, maturity_date: '2027-10-04', dates_manual: true },
  { id: 5, asset_class: 'fund', ticker: 'Index fund', isin: 'RU000A101X76', name: 'Index fund', ccy: 'RUB', price_source: 'moex', face_value: null, external_id: 'INDXF', dates_manual: false },
  { id: 6, asset_class: 'crypto', ticker: 'BTC', isin: null, name: 'Bitcoin', ccy: 'USD', price_source: 'coingecko', face_value: null, external_id: 'bitcoin', dates_manual: false },
  { id: 7, asset_class: 'crypto', ticker: 'ETH', isin: null, name: 'Ethereum', ccy: 'USD', price_source: 'coingecko', face_value: null, external_id: 'ethereum', dates_manual: false },
  { id: 8, asset_class: 'bond', ticker: 'CALLB31', isin: null, name: 'Callable bond 2031', ccy: 'RUB', price_source: 'moex', face_value: '1000.0000', external_id: 'CALLB31', maturity_date: '2031-06-15', call_date: '2028-06-15', dates_manual: false },
  { id: 9, asset_class: 'bond', ticker: 'OLDB25', isin: null, name: 'Redeemed bond 2025', ccy: 'RUB', price_source: 'manual', face_value: '1000.0000', external_id: null, maturity_date: '2025-11-20', dates_manual: true },
  { id: 10, asset_class: 'bond', ticker: 'PERPB', isin: null, name: 'Perpetual bond', ccy: 'RUB', price_source: 'manual', face_value: '1000.0000', external_id: null, dates_manual: false },
]

const CREATED = '2024-09-22T09:00:00Z'

function pos(
  id: number,
  name: string,
  asset_class: AssetClass,
  ccy: string,
  extra: Partial<S['PositionRead']> = {},
): S['PositionRead'] {
  return {
    id,
    name,
    asset_class,
    ccy,
    institution: null,
    instrument_id: null,
    counterparty: null,
    in_invest_portfolio: false,
    comment: null,
    maturity_date: null,
    return_pct: 100,
    is_active: true,
    created_at: CREATED,
    ...extra,
  }
}

export const MOCK_POSITIONS: S['PositionRead'][] = [
  pos(1, 'Debit card', 'bank_cash', 'RUB', { institution: 'Everyday Bank' }),
  pos(2, 'Savings account', 'deposit', 'RUB', { institution: 'Large Bank', maturity_date: '2027-06-15' }),
  pos(3, 'Cash dollars', 'cash', 'USD'),
  pos(4, 'Euro account', 'bank_cash', 'EUR', { institution: 'Wise' }),
  pos(5, 'Alipay', 'bank_cash', 'CNY', { institution: 'Alipay' }),
  pos(6, 'Current account', 'bank_cash', 'RSD', { institution: 'Raiffeisen Serbia' }),
  pos(7, 'Chequing', 'bank_cash', 'CAD', { institution: 'RBC' }),
  pos(8, 'Loan to Alex', 'receivable', 'RUB', { counterparty: 'Alex', comment: 'repaid in instalments', return_pct: 80 }),
  pos(9, 'Mortgage', 'liability', 'RUB', { institution: 'Large Bank' }),
  pos(10, 'Credit card', 'liability', 'RUB', { institution: 'Everyday Bank' }),
  pos(11, 'Large Bank shares', 'share', 'RUB', { institution: 'Brokerage', instrument_id: 1, in_invest_portfolio: true }),
  pos(12, 'Search Corp shares', 'share', 'RUB', { institution: 'Brokerage', instrument_id: 2, in_invest_portfolio: true }),
  pos(13, 'Government bond 2038', 'bond', 'RUB', { institution: 'Brokerage', instrument_id: 3, in_invest_portfolio: true }),
  pos(14, 'Eurobond 2027', 'bond', 'USD', { institution: 'Brokerage', instrument_id: 4, in_invest_portfolio: true }),
  pos(15, 'Index fund', 'fund', 'RUB', { institution: 'Brokerage', instrument_id: 5, in_invest_portfolio: true }),
  pos(16, 'Bitcoin', 'crypto', 'USD', { institution: 'Wallet app', instrument_id: 6 }),
  // No generated history: these appear (at zero) in a new week's draft.
  pos(18, 'Callable bond 2031', 'bond', 'RUB', { institution: 'Brokerage', instrument_id: 8, in_invest_portfolio: true }),
  pos(19, 'Redeemed bond 2025', 'bond', 'RUB', { institution: 'Brokerage', instrument_id: 9, in_invest_portfolio: true }),
  pos(20, 'Perpetual bond', 'bond', 'RUB', { institution: 'Brokerage', instrument_id: 10, in_invest_portfolio: true }),
  pos(17, 'Old e-wallet', 'bank_cash', 'RUB', { institution: 'Old e-wallet', is_active: false, comment: 'closed' }),
]

// ---------- snapshot generation ----------

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const N = 91
/** The newest weeks that have position rows; older weeks are per class, like the imported spreadsheet history. */
const POSITION_WEEKS = 8
const START = Date.UTC(2024, 8, 22)
const SPAN_DAYS = 783 // 2024-09-22 -> 2026-11-14
const DAY = 86_400_000

function isoDate(i: number): string {
  const days = Math.round((i * SPAN_DAYS) / (N - 1))
  return new Date(START + days * DAY).toISOString().slice(0, 10)
}

type Traj =
  | { kind: 'balance'; start: number; end: number; noise: number; from?: number; to?: number }
  | { kind: 'priced'; qty0: number; qty1: number; p0: number; p1: number; vol: number; qtyDigits: number; from?: number; to?: number }

const TRAJ: Record<number, Traj> = {
  1: { kind: 'balance', start: 280_000, end: 610_000, noise: 0.25 },
  2: { kind: 'balance', start: 1_400_000, end: 3_300_000, noise: 0.01 },
  3: { kind: 'balance', start: 5_000, end: 8_200, noise: 0.04 },
  4: { kind: 'balance', start: 3_100, end: 6_400, noise: 0.06 },
  5: { kind: 'balance', start: 11_000, end: 21_500, noise: 0.08 },
  6: { kind: 'balance', start: 160_000, end: 420_000, noise: 0.1, from: 8 },
  7: { kind: 'balance', start: 1_800, end: 5_300, noise: 0.08, from: 30 },
  8: { kind: 'balance', start: 350_000, end: 180_000, noise: 0 },
  9: { kind: 'balance', start: -4_600_000, end: -3_750_000, noise: 0 },
  10: { kind: 'balance', start: -40_000, end: -95_000, noise: 0.6 },
  11: { kind: 'priced', qty0: 1_400, qty1: 3_100, p0: 255, p1: 318, vol: 0.05, qtyDigits: 0 },
  12: { kind: 'priced', qty0: 90, qty1: 230, p0: 3_400, p1: 4_650, vol: 0.06, qtyDigits: 0 },
  13: { kind: 'priced', qty0: 1_500, qty1: 2_600, p0: 820, p1: 905, vol: 0.015, qtyDigits: 0 },
  14: { kind: 'priced', qty0: 20, qty1: 52, p0: 94, p1: 99, vol: 0.01, qtyDigits: 0 },
  15: { kind: 'priced', qty0: 90_000, qty1: 310_000, p0: 6.4, p1: 7.9, vol: 0.04, qtyDigits: 0 },
  16: { kind: 'priced', qty0: 0.04, qty1: 0.115, p0: 58_000, p1: 104_000, vol: 0.12, qtyDigits: 8, from: 18 },
  17: { kind: 'balance', start: 14_000, end: 3_000, noise: 0.2, to: 35 },
}

const FX_BASE: Record<string, { start: number; end: number; vol: number }> = {
  USD: { start: 91, end: 82, vol: 0.02 },
  EUR: { start: 101, end: 94, vol: 0.02 },
  CNY: { start: 12.8, end: 11.4, vol: 0.015 },
  RSD: { start: 0.86, end: 0.8, vol: 0.012 },
  CAD: { start: 67, end: 60, vol: 0.02 },
}

function toCents(x: number): number {
  return Math.round(x * 100)
}
function centsToStr(c: number): string {
  const neg = c < 0
  const s = Math.abs(c).toString().padStart(3, '0')
  return `${neg ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}00` // scale 4, like the real API
}

interface BuiltSnapshot {
  summary: S['SnapshotSummary']
  detail: S['SnapshotDetail']
}

function build(): BuiltSnapshot[] {
  const rng = mulberry32(20240922)
  const fxWalk: Record<string, number> = { USD: 0, EUR: 0, CNY: 0, RSD: 0, CAD: 0 }
  const priceWalk: Record<number, number> = {}
  const out: BuiltSnapshot[] = []

  for (let i = 0; i < N; i++) {
    const frac = i / (N - 1)
    const fx: Record<string, number> = { RUB: 1 }
    for (const [ccy, p] of Object.entries(FX_BASE)) {
      fxWalk[ccy] = fxWalk[ccy] * 0.92 + (rng() - 0.5) * p.vol * 2
      fx[ccy] = Number((((p.start + (p.end - p.start) * frac)) * (1 + fxWalk[ccy])).toFixed(4))
    }

    const fullItems: S['SnapshotItemRead'][] = []
    const snapId = i + 1
    for (const position of MOCK_POSITIONS) {
      const t = TRAJ[position.id]
      if (!t || (t.from ?? 0) > i || i > (t.to ?? N)) continue
      const f = Math.min(1, Math.max(0, frac))
      let qty: number | null = null
      let price: number | null = null
      let valueCcy: number
      if (t.kind === 'balance') {
        valueCcy = (t.start + (t.end - t.start) * f) * (1 + (rng() - 0.5) * 2 * t.noise)
      } else {
        priceWalk[position.id] = (priceWalk[position.id] ?? 0) * 0.9 + (rng() - 0.5) * t.vol * 2
        qty = Number((t.qty0 + (t.qty1 - t.qty0) * f).toFixed(t.qtyDigits))
        price = Number((t.p0 * Math.pow(t.p1 / t.p0, f) * Math.exp(priceWalk[position.id])).toFixed(2))
        valueCcy = qty * price
      }
      const valueCcyCents = toCents(valueCcy)
      const rate = fx[position.ccy]
      // The share is set on the position-level weeks only; the older history counts everything.
      const returnPct = i < N - POSITION_WEEKS ? 100 : position.return_pct!
      const valueBaseCents = Math.round((valueCcyCents * rate * returnPct) / 100)
      fullItems.push({
        id: snapId * 100 + position.id,
        position_id: position.id,
        position_name: position.name,
        asset_class: position.asset_class,
        qty: qty === null ? null : qty.toFixed(8),
        price: price === null ? null : price.toFixed(4),
        ccy: position.ccy,
        fx_rate: rate.toFixed(8),
        value_ccy: centsToStr(valueCcyCents),
        value_base: centsToStr(valueBaseCents),
        return_pct: returnPct,
        in_invest_portfolio: position.in_invest_portfolio,
        price_origin: null,
        price_date: null,
      })
    }

    const centsOf = (s: string) => Math.round(Number(s) * 100) // fake data: at most 2 meaningful decimals

    // Like the real import: legacy snapshots have one RUB item per asset class, no position, qty or price.
    // Only the newest POSITION_WEEKS snapshots are position-level.
    const isLegacy = i < N - POSITION_WEEKS
    let items = fullItems
    if (isLegacy) {
      const perClass = new Map<AssetClass, number>()
      for (const it of fullItems)
        perClass.set(it.asset_class, (perClass.get(it.asset_class) ?? 0) + centsOf(it.value_base))
      items = [...perClass.entries()]
        .sort((a, b) => ASSET_ORDER.indexOf(a[0]) - ASSET_ORDER.indexOf(b[0]))
        .map(([asset_class, cents], k) => ({
          id: snapId * 100 + k + 1,
          position_id: null,
          position_name: null,
          asset_class,
          qty: null,
          price: null,
          ccy: 'RUB',
          fx_rate: '1.00000000',
          value_ccy: centsToStr(cents),
          value_base: centsToStr(cents),
          return_pct: 100,
          in_invest_portfolio: false,
          price_origin: null,
          price_date: null,
        }))
    }
    const classCents = new Map<AssetClass, number>()
    const ccyCents = new Map<string, { ccy: number; base: number }>()
    let assets = 0
    let liabilities = 0
    for (const it of items) {
      const base = centsOf(it.value_base)
      classCents.set(it.asset_class, (classCents.get(it.asset_class) ?? 0) + base)
      const cur = ccyCents.get(it.ccy) ?? { ccy: 0, base: 0 }
      ccyCents.set(it.ccy, { ccy: cur.ccy + Math.round((centsOf(it.value_ccy) * it.return_pct) / 100), base: cur.base + base })
      if (it.asset_class === 'liability') liabilities += base
      else assets += base
    }

    const totals: S['SnapshotTotals'] = {
      assets_base: centsToStr(assets),
      liabilities_base: centsToStr(liabilities),
      net_worth_base: centsToStr(assets + liabilities),
    }
    const date = isoDate(i)
    // The latest snapshot mimics the imported full snapshot: source legacy_import, every item has a position.
    const source: S['SnapshotSource'] = 'legacy_import'
    const note = i === N - 1 ? 'Latest week' : null
    out.push({
      summary: { id: snapId, date, status: 'final', source, note, totals },
      detail: {
        id: snapId,
        date,
        status: 'final',
        source,
        note,
        totals,
        items,
        by_asset_class: [...classCents.entries()]
          .sort((a, b) => ASSET_ORDER.indexOf(a[0]) - ASSET_ORDER.indexOf(b[0]))
          .map(([asset_class, v]) => ({ asset_class, value_base: centsToStr(v) })),
        by_currency: [...ccyCents.entries()]
          .sort((a, b) => b[1].base - a[1].base)
          .map(([ccy, v]) => ({ ccy, value_ccy: centsToStr(v.ccy), value_base: centsToStr(v.base) })),
        issues: [],
        previous_id: i > 0 ? snapId - 1 : null,
        reopened: false,
      },
    })
  }
  return out
}

const ASSET_ORDER: AssetClass[] = ['bank_cash', 'cash', 'deposit', 'receivable', 'share', 'bond', 'fund', 'crypto', 'liability']

let built: BuiltSnapshot[] | null = null
export function getBuilt(): BuiltSnapshot[] {
  built ??= build()
  return built
}
