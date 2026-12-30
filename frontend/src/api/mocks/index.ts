// Stateful in-memory mock of the whole API (phase 1, 2 and 2.5), typed from the generated schema.
// It mirrors the server rules in docs/api-contract.md so the wizard works end to end with VITE_USE_MOCKS=true.
// State lives in module scope: it resets on page reload (or with resetMockState() in tests).
import type { components } from '../schema'
import { ApiError } from '../errors'
import { compareDecimal, decimalAbs, decimalSub, decimalSum, formatMoney, isNegative, isZero, percentOf } from '../../lib/money'
import { ASSET_CLASS_ORDER, PRICED_CLASSES, PRICE_SOURCE_LABEL } from '../../lib/labels'
import { addDays } from '../../lib/dates'
import { expectedCcy } from '../../lib/returnPct'
import { MOCK_MOEX_DATES, readInstrument } from './bondDates'
import { getBuilt, MOCK_CURRENCIES, MOCK_INSTRUMENTS, MOCK_POSITIONS } from './data'
import { clearInterestState, makeInterestApi, resetInterestState } from './interest'
import { clearPlanState, makePlanApi, resetPlanState } from './plan'
import { decimalPlaces, integerDigits, isNegativeValue, isPositive, mulFixed, toFixed } from './decimal'

type S = components['schemas']
type Detail = S['SnapshotDetail']
type Item = S['SnapshotItemRead']

let delayMs = 120
const delay = () => (delayMs > 0 ? new Promise<void>((r) => setTimeout(r, delayMs)) : Promise.resolve())
/** Tests set this to 0. */
export function setMockDelay(ms: number) {
  delayMs = ms
}

interface State {
  positions: S['PositionRead'][]
  instruments: S['InstrumentRead'][]
  snapshots: Detail[] // ascending by date
  fx: Map<string, S['FxRateRead'][]>
  /** Final state of snapshots that were reopened and are drafts again, by id. Deleting such a draft restores it. */
  reopenedFrom: Map<number, Detail>
  /** Instruments whose next price refresh fails once (a rate-limited source); the failure is used up when reported. */
  priceFailures: Set<number>
  nextId: { position: number; instrument: number; snapshot: number; item: number }
}

let state: State = createState()

function createState(): State {
  const snapshots = structuredClone(getBuilt().map((b) => b.detail))
  const latest = snapshots[snapshots.length - 1]
  const fx = new Map<string, S['FxRateRead'][]>()
  const seen = new Map<string, string>()
  for (const it of latest.items) if (it.ccy !== 'RUB') seen.set(it.ccy, it.fx_rate)
  fx.set(
    latest.date,
    [...seen.entries()].map(([ccy, rate]) => ({
      ccy,
      rate_to_base: toFixed(rate, 8),
      date: latest.date,
      source: 'manual' as const,
    })),
  )
  return {
    positions: structuredClone(MOCK_POSITIONS),
    instruments: structuredClone(MOCK_INSTRUMENTS),
    snapshots,
    fx,
    reopenedFrom: new Map(),
    priceFailures: new Set([6]),
    nextId: {
      position: Math.max(...MOCK_POSITIONS.map((p) => p.id)) + 1,
      instrument: Math.max(...MOCK_INSTRUMENTS.map((i) => i.id)) + 1,
      snapshot: Math.max(...snapshots.map((s) => s.id)) + 1,
      item: 1_000_000,
    },
  }
}

/** Tests: the instruments whose next price refresh fails once. */
export function setMockPriceFailures(instrumentIds: number[]) {
  state.priceFailures = new Set(instrumentIds)
}

/** Data mode of the mock database. Defaults to `own`, so only tests that ask for `demo` see the banner. */
let dataMode: S['DataMode'] = 'own'
export function setMockDataMode(mode: S['DataMode']) {
  dataMode = mode
}

export function resetMockState() {
  state = createState()
  resetPlanState()
  resetInterestState()
  dataMode = 'own'
  cbrDown = false
  marketDown = false
}

/** Made-up quotes by instrument id (the real server asks MOEX, CoinGecko and Yahoo). `atFace`: no trade, the bond is valued at face. */
const MOCK_QUOTES: Record<number, { price: string; atFace?: boolean }> = {
  1: { price: '321.5' },
  2: { price: '4700' },
  3: { price: '1000', atFace: true },
  5: { price: '8' },
  6: { price: '105000' },
  7: { price: '3500' },
  8: { price: '990' },
}

/** The last weekday on or before `date`: markets have no quote for a weekend. */
function lastWeekday(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay()
  return addDays(date, day === 0 ? -2 : day === 6 ? -1 : 0)
}

const notFound = (what: string) => new ApiError(404, { detail: `${what} not found` })
const conflict = (detail: string) => new ApiError(409, { detail })
const invalid = (detail: string) => new ApiError(422, { detail })

function findSnapshot(id: number): Detail {
  const s = state.snapshots.find((x) => x.id === id)
  if (!s) throw notFound('Snapshot')
  return s
}
function checkMaturity(date: string | null | undefined, cls: S['AssetClass']) {
  if (date != null && cls !== 'deposit') throw invalid('Only a deposit has a maturity date')
}

function findPosition(id: number): S['PositionRead'] {
  const p = state.positions.find((x) => x.id === id)
  if (!p) throw notFound('Position')
  return p
}
function summaryOf(d: Detail): S['SnapshotSummary'] {
  return { id: d.id, date: d.date, status: d.status, source: d.source, note: d.note, totals: d.totals }
}
function previousFinal(date: string, excludeId?: number): Detail | undefined {
  return [...state.snapshots].reverse().find((s) => s.status === 'final' && s.date < date && s.id !== excludeId)
}

// ---- recompute: values, totals, breakdowns, issues ----

interface RawItem {
  position_id: number
  /** Class to validate and store the row under; defaults to the position's current class. */
  cls?: S['AssetClass']
  qty: string | null
  price: string | null
  value_ccy: string | null // required for non-priced classes
  /** Where the price came from (priced classes); carried over from the row unless a write changes it. */
  origin?: S['PriceOrigin'] | null
  priceDate?: string | null
}

function fxRateFor(ccy: string, date: string): string {
  if (ccy === 'RUB') return '1.00000000'
  const rate = state.fx.get(date)?.find((r) => r.ccy === ccy)
  if (!rate) throw invalid(`No FX rate for ${ccy} on ${date}`)
  return toFixed(rate.rate_to_base, 8)
}

/** value_ccy x fx x share / 100, rounded once, half up, to the kopeck (like the server). */
const valueInBase = (valueCcy: string, fx: string, returnPct: number): string => toFixed(mulFixed(mulFixed(valueCcy, fx, 12), mulFixed(returnPct, '0.01', 2), 2), 4)

/** Like the server: a whole percent 0..100, and only a receivable may differ from 100. */
function checkReturn(value: number | null | undefined, cls: S['AssetClass']) {
  if (value === undefined) return
  if (value === null || !Number.isInteger(value) || value < 0 || value > 100) throw invalid('return_pct must be a whole number from 0 to 100')
  if (value !== 100 && cls !== 'receivable') throw invalid('Only a receivable has a chance of return')
}

function buildItem(raw: RawItem, date: string, existingId?: number, keepCcy?: string, keepFlag?: boolean, keepReturn?: number): Item {
  const p = findPosition(raw.position_id)
  const cls = raw.cls ?? p.asset_class
  const priced = PRICED_CLASSES.includes(cls)
  // A reopened week keeps the currency its row was recorded in (like the class), whatever the position says now.
  const ccy = keepCcy ?? p.ccy
  const fx = fxRateFor(ccy, date)
  const valueCcy = priced ? mulFixed(raw.qty ?? '0', raw.price ?? '0', 4) : toFixed(raw.value_ccy ?? '0', 4)
  // A new week's draft follows the position; a reopened week keeps the share its row was recorded with.
  const returnPct = cls !== 'receivable' ? 100 : (keepReturn ?? p.return_pct ?? 100)
  return {
    id: existingId ?? state.nextId.item++,
    position_id: p.id,
    position_name: p.name,
    asset_class: cls,
    qty: priced ? toFixed(raw.qty ?? '0', 8) : null,
    price: priced ? toFixed(raw.price ?? '0', 8) : null,
    ccy,
    fx_rate: fx,
    value_ccy: valueCcy,
    value_base: valueInBase(valueCcy, fx, returnPct),
    return_pct: returnPct,
    // A new week's draft copies the position's flag; a reopened week keeps the flag its row was recorded with.
    in_invest_portfolio: keepFlag ?? p.in_invest_portfolio,
    price_origin: priced ? (raw.origin ?? null) : null,
    price_date: priced ? (raw.priceDate ?? null) : null,
  }
}

/** Mirrors the backend column types: too many places is a 422, never rounded. */
function checkNumber(label: string, value: string | number, places: number, intDigits: number, opts: { nonNegative?: boolean } = {}) {
  let text: string
  try {
    text = String(value)
    toFixed(text, 0)
  } catch {
    throw invalid(`${label}: not a valid number`)
  }
  if (decimalPlaces(text) > places) throw invalid(`${label}: at most ${places} decimal places`)
  if (integerDigits(text) > intDigits) throw invalid(`${label}: too many digits`)
  if (opts.nonNegative && isNegativeValue(text)) throw invalid(`${label}: must not be negative`)
}

function computeIssues(d: Detail): S['SnapshotIssue'][] {
  const issues: S['SnapshotIssue'][] = []
  const prev = previousFinal(d.date, d.id)
  const prevByPos = new Map(prev?.items.filter((i) => i.position_id !== null).map((i) => [i.position_id, i]))
  for (const it of d.items) {
    if (it.position_id === null) continue
    const name = it.position_name ?? `Position ${it.position_id}`
    if (it.asset_class !== 'liability' && isNegative(it.value_ccy)) {
      issues.push({ code: 'negative_balance', position_id: it.position_id, message: `${name} has a negative balance (${formatMoney(it.value_base, 'RUB', { digits: 0 })}).` })
    }
    const before = prevByPos.get(it.position_id)
    if (before) {
      const delta = decimalSub(it.value_base, before.value_base)
      const big = compareDecimal(decimalAbs(delta), '10000') >= 0
      const pct = compareDecimal(before.value_base, '0') === 0 ? '100.00' : percentOf(decimalAbs(delta), decimalAbs(before.value_base))
      if (big && compareDecimal(pct, '20') >= 0) {
        issues.push({ code: 'large_change', position_id: it.position_id, message: `${name} changed by ${formatMoney(delta, 'RUB', { signed: true, digits: 0 })} since the previous snapshot (${formatMoney(before.value_base, 'RUB', { digits: 0 })} to ${formatMoney(it.value_base, 'RUB', { digits: 0 })}).` })
      }
    }
    if (state.positions.find((p) => p.id === it.position_id)?.is_active === false) {
      issues.push({ code: 'archived_position', position_id: it.position_id, message: `${name} is archived but still has a row in this snapshot.` })
    }
  }
  const have = new Set(d.items.map((i) => i.position_id))
  for (const p of state.positions) {
    if (p.is_active && !have.has(p.id)) {
      issues.push({ code: 'missing_position', position_id: p.id, message: `${p.name} is active but has no row in this snapshot.` })
    }
  }
  return issues
}

/** Recomputes derived fields of a snapshot from its items and the FX rates of its date. Throws 422 on a missing rate. */
function rebuild(d: Detail, raws: RawItem[]): Detail {
  const items = raws.map((r) => {
    const old = d.items.find((i) => i.position_id === r.position_id)
    const reopened = state.reopenedFrom.has(d.id)
    return buildItem(r, d.date, old?.id, reopened ? old?.ccy : undefined, reopened ? old?.in_invest_portfolio : undefined, reopened ? old?.return_pct : undefined)
  })
  return withDerived({ ...d, items })
}

function withDerived(d: Detail): Detail {
  const assets = decimalSum(d.items.filter((i) => i.asset_class !== 'liability').map((i) => i.value_base))
  const liabilities = decimalSum(d.items.filter((i) => i.asset_class === 'liability').map((i) => i.value_base))
  const byClass = ASSET_CLASS_ORDER.flatMap((c) => {
    const rows = d.items.filter((i) => i.asset_class === c)
    return rows.length ? [{ asset_class: c, value_base: toFixed(decimalSum(rows.map((r) => r.value_base)), 4) }] : []
  })
  const ccys = [...new Set(d.items.map((i) => i.ccy))]
  const byCurrency = ccys.map((ccy) => {
    const rows = d.items.filter((i) => i.ccy === ccy)
    return {
      ccy,
      // Receivables count with their share, so it matches value_base.
      value_ccy: toFixed(decimalSum(rows.map(expectedCcy)), 4),
      value_base: toFixed(decimalSum(rows.map((r) => r.value_base)), 4),
    }
  })
  const next: Detail = {
    ...d,
    totals: {
      assets_base: toFixed(assets, 4),
      liabilities_base: toFixed(liabilities, 4),
      net_worth_base: toFixed(decimalSum([assets, liabilities]), 4),
    },
    by_asset_class: byClass,
    by_currency: byCurrency,
    previous_id: previousFinal(d.date, d.id)?.id ?? null,
    reopened: d.status === 'draft' && state.reopenedFrom.has(d.id),
    issues: [],
  }
  next.issues = computeIssues(next)
  return next
}

function rawOf(it: Item): RawItem {
  return {
    position_id: it.position_id!,
    cls: it.asset_class,
    qty: it.qty,
    price: it.price,
    value_ccy: it.value_ccy,
    origin: it.price_origin,
    priceDate: it.price_date,
  }
}

function replaceSnapshot(next: Detail) {
  state.snapshots = state.snapshots.map((s) => (s.id === next.id ? next : s))
}

function requireDraft(d: Detail) {
  if (d.status !== 'draft') throw conflict('This snapshot is final. Reopen it to edit.')
}

/** Reads recompute issues and previous_id so they reflect position changes made after the last write. */
function fresh(d: Detail): Detail {
  return { ...d, previous_id: previousFinal(d.date, d.id)?.id ?? null, issues: computeIssues(d) }
}

/**
 * Sets the currency of positions from now on: the rows of the open draft keep their number and are revalued at the
 * new currency's rate (422 and nothing changed when the draft's date has no such rate). Past snapshots keep theirs.
 */
function changeCurrency(positions: S['PositionRead'][], ccy: string) {
  const ids = new Set(positions.map((p) => p.id))
  // A reopened week keeps its recorded currencies: only a new week's draft is revalued.
  const draft = state.snapshots.find((s) => s.status === 'draft' && !state.reopenedFrom.has(s.id))
  const rebuilt = draft && draft.items.some((i) => i.position_id !== null && ids.has(i.position_id))
  let next: Detail | undefined
  if (draft && rebuilt) {
    // Validate and build first, so a missing rate leaves everything untouched.
    const saved = positions.map((p) => ({ p, ccy: p.ccy }))
    positions.forEach((p) => (p.ccy = ccy))
    try {
      next = rebuild(draft, draft.items.filter((i) => i.position_id !== null).map(rawOf))
    } catch (e) {
      saved.forEach(({ p, ccy: old }) => (p.ccy = old))
      throw e
    }
  } else {
    positions.forEach((p) => (p.ccy = ccy))
  }
  if (next) replaceSnapshot(next)
}

/** Tests: make the next CBR refreshes fail like an unreachable Central Bank (502). */
let cbrDown = false
export function setMockCbrDown(down: boolean) {
  cbrDown = down
}

/** Tests: make the price-source suggestion fail like an unreachable MOEX / CoinGecko (502). */
let marketDown = false
export function setMockMarketDown(down: boolean) {
  marketDown = down
}

// Made-up lookup lists standing in for what MOEX and CoinGecko know.
const KNOWN_MOEX: Record<string, { name: string; isin?: string; faceValue?: string }> = {
  LBNK: { name: 'Large Bank' },
  SRCH: { name: 'Search Corp' },
  INDXF: { name: 'Index fund' },
  GOVB2038: { name: 'Government bond 2038', isin: 'XX0000000038', faceValue: '1000' },
  CORPB30: { name: 'Corporate bond 2030', isin: 'XX0000000030', faceValue: '1000' },
}
const KNOWN_COINS: Record<string, string> = { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana' }

// Official-looking rates used when no earlier rate is known for a currency.
const CBR_FALLBACK: Record<string, string> = { USD: '81.5000', EUR: '94.2000', CNY: '11.3000', RSD: '0.8000', CAD: '59.8000' }

function lastDayOf(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

const planApi = makePlanApi(delay)
const interestApi = makeInterestApi(delay)

/** Plan months with a typed-in portfolio fact (month "YYYY-MM" to value): the manual points of the invest-portfolio line. */
async function manualInvestMonths(): Promise<Map<string, string>> {
  const byMonth = new Map<string, string>()
  for (const plan of await planApi.plans()) {
    for (const row of (await planApi.planVsActual(plan.year)).months) {
      if (row.portfolio_fact_source === 'manual' && row.portfolio_fact !== null) byMonth.set(`${plan.year}-${String(row.month).padStart(2, '0')}`, row.portfolio_fact)
    }
  }
  return byMonth
}

/** Final weeks whose rows all have a position (the imported per-class history does not). */
function positionWeeks(): Detail[] {
  return state.snapshots.filter((s) => s.status === 'final' && s.items.length > 0 && s.items.every((i) => i.position_id !== null))
}

/** Position-level weeks with no manual point for their month: the weekly points of the invest line. */
function investWeeks(manualByMonth: ReadonlyMap<string, string>): Detail[] {
  return positionWeeks().filter((s) => !manualByMonth.has(s.date.slice(0, 7)))
}

export const mockApi = {
  ...planApi,
  ...interestApi,
  // ---------- phase 7 ----------
  async appState(): Promise<S['AppStateRead']> {
    await delay()
    return { data_mode: dataMode, demo_seeded_at: dataMode === 'demo' ? '2026-12-01T09:00:00Z' : null }
  },
  /** Like the server: only in demo mode; wipes everything and leaves the mode at `own` for good. */
  async removeDemo(): Promise<void> {
    await delay()
    if (dataMode !== 'demo') throw conflict('There is no demo data to remove.')
    state.positions = []
    state.instruments = []
    state.snapshots = []
    state.fx = new Map()
    state.reopenedFrom = new Map()
    state.priceFailures = new Set()
    clearPlanState()
    clearInterestState()
    dataMode = 'own'
  },
  // ---------- phase 1 ----------
  async currencies(): Promise<S['CurrencyRead'][]> {
    await delay()
    return MOCK_CURRENCIES
  },
  async instruments(assetClass?: S['AssetClass']): Promise<S['InstrumentRead'][]> {
    await delay()
    return state.instruments.filter((i) => !assetClass || i.asset_class === assetClass).map((i) => readInstrument(i))
  },
  async createInstrument(body: S['InstrumentCreate']): Promise<S['InstrumentRead']> {
    await delay()
    if (state.instruments.some((i) => i.asset_class === body.asset_class && i.ticker.toLowerCase() === body.ticker.toLowerCase())) {
      throw conflict(`Instrument ${body.ticker} already exists`)
    }
    if (body.price_source !== 'manual' && !body.external_id?.trim()) throw invalid('An external id is required when the price source is not manual')
    const created: S['InstrumentRead'] = {
      id: state.nextId.instrument++,
      asset_class: body.asset_class,
      ticker: body.ticker,
      isin: body.isin ?? null,
      name: body.name,
      ccy: body.ccy,
      face_value: body.face_value == null ? null : toFixed(body.face_value, 4),
      price_source: body.price_source,
      external_id: body.external_id ?? null,
      dates_manual: false,
    }
    state.instruments.push(created)
    return readInstrument(created)
  },
  async positions(params: { asset_class?: S['AssetClass']; include_archived?: boolean } = {}): Promise<S['PositionRead'][]> {
    await delay()
    // Copies, like a network response: handing out the stored objects would let later edits mutate cached query data.
    return state.positions
      .filter((p) => (!params.asset_class || p.asset_class === params.asset_class) && (params.include_archived || p.is_active))
      .map((p) => ({ ...p }))
  },
  async createPosition(body: S['PositionCreate']): Promise<S['PositionRead']> {
    await delay()
    const same = state.positions.some(
      (p) =>
        p.name.toLowerCase() === body.name.toLowerCase() &&
        p.ccy === body.ccy &&
        (p.institution ?? '').toLowerCase() === (body.institution ?? '').toLowerCase(),
    )
    if (same) throw conflict(`A position named "${body.name}" in ${body.ccy} already exists at this institution`)
    checkMaturity(body.maturity_date, body.asset_class)
    checkReturn(body.return_pct, body.asset_class)
    // Server default when the flag is omitted or null: all bonds, plus deposits and shares in RUB.
    const defaultFlag = body.asset_class === 'bond' || ((body.asset_class === 'deposit' || body.asset_class === 'share') && body.ccy === 'RUB')
    const created: S['PositionRead'] = {
      id: state.nextId.position++,
      name: body.name,
      asset_class: body.asset_class,
      ccy: body.ccy,
      institution: body.institution ?? null,
      instrument_id: body.instrument_id ?? null,
      counterparty: body.counterparty ?? null,
      in_invest_portfolio: body.in_invest_portfolio ?? defaultFlag,
      comment: body.comment ?? null,
      maturity_date: body.maturity_date ?? null,
      return_pct: body.return_pct ?? 100,
      is_active: true,
      created_at: new Date().toISOString(),
    }
    state.positions.push(created)
    return created
  },
  async updatePosition(id: number, body: S['PositionUpdate']): Promise<S['PositionRead']> {
    await delay()
    const p = findPosition(id)
    // Validate everything first: a rejected request changes nothing.
    checkMaturity(body.maturity_date, body.asset_class ?? p.asset_class)
    checkReturn(body.return_pct, body.asset_class ?? p.asset_class)
    if (body.name != null) {
      const name = body.name
      if (state.positions.some((o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase() && o.ccy === p.ccy && (o.institution ?? '') === ((body.institution !== undefined ? body.institution : p.institution) ?? ''))) {
        throw conflict(`A position named "${name}" in ${p.ccy} already exists at this institution`)
      }
    }
    if (body.instrument_id != null) {
      const ins = state.instruments.find((i) => i.id === body.instrument_id)
      if (!ins) throw notFound('Instrument')
      if (ins.asset_class !== (body.asset_class ?? p.asset_class)) throw invalid(`The instrument is a ${ins.asset_class}, the position a ${body.asset_class ?? p.asset_class}`)
      if (ins.ccy !== p.ccy) throw invalid(`The instrument is in ${ins.ccy}, the position in ${p.ccy}`)
    }
    const ccyChange = body.ccy != null && body.ccy !== p.ccy
    if (ccyChange) {
      // Like the server: securities and crypto take their currency from the instrument.
      if (p.instrument_id !== null || PRICED_CLASSES.includes(p.asset_class)) {
        throw invalid('The currency of a security comes from its instrument: change it there')
      }
      if (!MOCK_CURRENCIES.some((c) => c.code === body.ccy)) throw invalid(`Unknown currency ${body.ccy}`)
      changeCurrency([p], body.ccy!) // throws (nothing changed) when the draft has no rate for it
    }
    if (body.name != null) {
      p.name = body.name
      // Rows of every snapshot (final ones too) show the position's current name.
      state.snapshots = state.snapshots.map((s) => ({
        ...s,
        items: s.items.map((i) => (i.position_id === id ? { ...i, position_name: body.name! } : i)),
      }))
    }
    if (body.asset_class != null) {
      const from = p.asset_class
      const to = body.asset_class
      p.asset_class = to
      // Like the server: a new week's draft row follows when the kind stays the same (security <-> security, balance <->
      // balance) and the liability sign rule holds. A reopened week and final weeks keep their classes.
      if (to !== from && PRICED_CLASSES.includes(to) === PRICED_CLASSES.includes(from)) {
        state.snapshots = state.snapshots.map((sn) =>
          sn.status === 'draft' && !state.reopenedFrom.has(sn.id)
            ? withDerived({
                ...sn,
                items: sn.items.map((i) => {
                  if (i.position_id !== id || (to === 'liability' && isPositive(i.value_ccy))) return i
                  // A row that leaves the receivables with its position counts in full again.
                  return to === 'receivable' ? { ...i, asset_class: to } : { ...i, asset_class: to, return_pct: 100, value_base: valueInBase(i.value_ccy, i.fx_rate, 100) }
                }),
              })
            : sn,
        )
      }
    }
    if (body.institution !== undefined) p.institution = body.institution
    if (body.instrument_id !== undefined) p.instrument_id = body.instrument_id // the draft row keeps its quantity and price
    if (body.counterparty !== undefined) p.counterparty = body.counterparty
    if (body.in_invest_portfolio != null) {
      p.in_invest_portfolio = body.in_invest_portfolio
      // Like the server: any open draft's row follows the position, a reopened week's too (phase 4.4); final weeks keep theirs.
      const flag = body.in_invest_portfolio
      state.snapshots = state.snapshots.map((s) =>
        s.status === 'draft'
          ? { ...s, items: s.items.map((i) => (i.position_id === id ? { ...i, in_invest_portfolio: flag } : i)) }
          : s,
      )
    }
    if (body.is_active != null) p.is_active = body.is_active
    if (body.comment !== undefined) p.comment = body.comment
    if (body.maturity_date !== undefined) p.maturity_date = body.maturity_date
    // Like the server: a sent share goes to the open draft's receivable row too, a reopened week's included.
    if (body.return_pct != null) {
      const share = body.return_pct
      p.return_pct = share
      state.snapshots = state.snapshots.map((s) =>
        s.status === 'draft' && s.items.some((i) => i.position_id === id && i.asset_class === 'receivable')
          ? withDerived({
              ...s,
              items: s.items.map((i) => (i.position_id === id && i.asset_class === 'receivable' ? { ...i, return_pct: share, value_base: valueInBase(i.value_ccy, i.fx_rate, share) } : i)),
            })
          : s,
      )
    }
    if (p.asset_class !== 'receivable') p.return_pct = 100
    // Like the server: only a deposit keeps a maturity date.
    if (p.asset_class !== 'deposit') p.maturity_date = null
    return { ...p }
  },
  /** Like the server: trimmed exact match, merging onto an existing bank is allowed, nothing is written on a collision. */
  async renameInstitution(body: S['InstitutionRename']): Promise<S['InstitutionRenameResult']> {
    await delay()
    const from = body.from_name.trim()
    const to = body.to_name.trim()
    if (!to) throw invalid('The new name must not be empty')
    const affected = state.positions.filter((p) => p.institution === from)
    if (affected.length === 0) throw notFound('Bank')
    if (from === to) return { updated: 0 }
    // Only the target bank can collide, on an exact (name, bank, currency) match.
    for (const p of affected) {
      if (state.positions.some((o) => o.institution === to && o.name === p.name && o.ccy === p.ccy)) {
        throw conflict(`A position named "${p.name}" in ${p.ccy} already exists at ${to}`)
      }
    }
    for (const p of affected) p.institution = to
    return { updated: affected.length }
  },
  /** A simplified model of the server: the same mapping rules, but a made-up lookup list and no real MOEX / CoinGecko / Yahoo calls. Same rules as the server: USD shares go to Yahoo (never looked up on MOEX), RUB securities to MOEX when it knows them, crypto to CoinGecko, the rest manual. */
  async suggestPriceSource(body: S['PriceSourceSuggestionRequest']): Promise<S['PriceSourceSuggestion']> {
    await delay()
    const ticker = body.ticker.trim().toUpperCase()
    const manual = (reason: string): S['PriceSourceSuggestion'] => ({ price_source: 'manual', external_id: null, face_value: null, reason })
    if (body.asset_class === 'share' && body.ccy === 'USD') {
      return { price_source: 'yahoo', external_id: body.ticker.trim(), face_value: null, reason: 'US shares are priced by Yahoo Finance.' }
    }
    if (body.asset_class === 'crypto') {
      if (marketDown) throw new ApiError(502, { detail: 'CoinGecko is not answering' })
      const id = body.external_id?.trim() || KNOWN_COINS[ticker]
      return id && Object.values(KNOWN_COINS).includes(id)
        ? { price_source: 'coingecko', external_id: id, face_value: null, reason: `Found on CoinGecko as ${id}.` }
        : manual('CoinGecko does not know this coin.')
    }
    if (body.asset_class === 'share' || body.asset_class === 'fund' || body.asset_class === 'bond') {
      if (marketDown) throw new ApiError(502, { detail: 'MOEX is not answering' })
      // Bonds are looked up by ISIN first, then by ticker (as on the server); the ISIN is then the external id.
      const isin = body.isin?.trim().toUpperCase()
      const byIsin = body.asset_class === 'bond' && isin ? Object.values(KNOWN_MOEX).find((k) => k.isin === isin) : undefined
      const known = byIsin ?? KNOWN_MOEX[ticker]
      if (body.ccy === 'RUB' && known) {
        return {
          price_source: 'moex',
          external_id: byIsin ? isin! : ticker,
          face_value: body.asset_class === 'bond' && known.faceValue ? toFixed(known.faceValue, 4) : null,
          reason: `Found on MOEX as ${known.name}.`,
        }
      }
      return manual('MOEX does not list this security in this currency.')
    }
    return manual('This class has no market price.')
  },
  async updateInstrument(id: number, body: S['InstrumentUpdate']): Promise<S['InstrumentRead']> {
    await delay()
    const ins = state.instruments.find((i) => i.id === id)
    if (!ins) throw notFound('Instrument')
    const ticker = body.ticker ?? ins.ticker
    if (state.instruments.some((o) => o.id !== id && o.asset_class === ins.asset_class && o.ticker.toLowerCase() === ticker.toLowerCase())) {
      throw conflict(`Instrument ${ticker} already exists`)
    }
    if (body.name != null && body.name.trim() === '') throw invalid('The name must not be empty')
    if (body.ccy != null && !MOCK_CURRENCIES.some((c) => c.code === body.ccy)) throw invalid(`Unknown currency ${body.ccy}`)
    // Only a change of the source or the id is checked, so an instrument saved before the rule can still be renamed.
    if ((body.price_source != null || body.external_id !== undefined) && (body.price_source ?? ins.price_source) !== 'manual') {
      const externalId = body.external_id !== undefined ? body.external_id : ins.external_id
      if (!externalId?.trim()) throw invalid('An external id is required when the price source is not manual')
    }
    const dates = (['maturity_date', 'put_date', 'call_date'] as const).filter((k) => body[k] !== undefined)
    if (ins.asset_class !== 'bond' && dates.some((k) => body[k] !== null)) throw invalid('Only a bond has maturity, put and call dates')
    if (body.dates_manual === null) throw invalid('dates_manual must be true or false')
    // All or nothing: a currency change needs a rate for every open draft that holds the instrument.
    const holders = state.positions.filter((p) => p.instrument_id === id)
    if (body.ccy != null && body.ccy !== ins.ccy) changeCurrency(holders, body.ccy)
    if (body.name != null) ins.name = body.name
    ins.ticker = ticker
    if (body.isin !== undefined) ins.isin = body.isin
    if (body.ccy != null) ins.ccy = body.ccy
    if (body.face_value !== undefined) ins.face_value = body.face_value == null ? null : toFixed(body.face_value, 4)
    if (body.price_source != null) ins.price_source = body.price_source
    if (body.external_id !== undefined) ins.external_id = body.external_id
    for (const k of dates) ins[k] = body[k]
    if (body.dates_manual !== undefined) ins.dates_manual = body.dates_manual
    else if (dates.length > 0) ins.dates_manual = true
    return readInstrument(ins)
  },

  /** One rate per snapshot date, oldest first (drafts included). Stored rates are used; other dates get a steady made-up rate. */
  async fxSeries(ccy: string): Promise<S['FxRatePoint'][]> {
    await delay()
    if (ccy === 'RUB' || !MOCK_CURRENCIES.some((c) => c.code === ccy)) throw invalid(`No series for ${ccy}`)
    return state.snapshots.map((s, index) => {
      const stored = state.fx.get(s.date)?.find((r) => r.ccy === ccy)
      const day = Math.floor(Date.parse(`${s.date}T00:00:00Z`) / 86_400_000)
      const rate = stored ? toFixed(stored.rate_to_base, 8) : toFixed(String(ccy === 'EUR' ? 95 + (day % 10) : 85 + (day % 10)), 8)
      // The oldest week has no stored rate of its own: it uses the previous day's (an approximate point).
      const approximate = index === 0 && !stored
      return { date: s.date, rate_to_base: rate, rate_date: approximate ? addDays(s.date, -1) : s.date, source: stored?.source ?? 'cbr' }
    })
  },

  // ---------- snapshots ----------
  /** Newest first, like the real endpoint. */
  async snapshots(): Promise<S['SnapshotSummary'][]> {
    await delay()
    return state.snapshots.map(summaryOf).reverse()
  },
  async snapshot(id: number): Promise<Detail> {
    await delay()
    const s = findSnapshot(id)
    return s.status === 'draft' ? fresh(s) : s
  },
  async createSnapshot(body: S['SnapshotCreate']): Promise<Detail> {
    await delay()
    if (state.snapshots.some((s) => s.status === 'draft')) throw conflict('A draft already exists. Finish or discard it first.')
    if (state.snapshots.some((s) => s.date === body.date)) throw conflict(`A snapshot for ${body.date} already exists`)
    const lastFinal = previousFinal('9999-12-31')
    if (lastFinal && body.date <= lastFinal.date) throw conflict(`The date must be after the latest final snapshot (${lastFinal.date})`)
    // The copy source is the latest final snapshot that has position-level rows.
    const latest = [...state.snapshots].reverse().find((s) => s.status === 'final' && s.items.some((i) => i.position_id !== null))
    // FX rates for the new date: copy the latest known rates unless the date already has some.
    if (!state.fx.has(body.date)) {
      const known = [...state.fx.keys()].sort().filter((d) => d < body.date).pop()
      if (known) state.fx.set(body.date, state.fx.get(known)!.map((r) => ({ ...r, date: body.date, source: 'manual' as const })))
    }
    const raws = new Map<number, RawItem>()
    // A new draft starts with last week's prices: origin "carried" on every priced row.
    for (const it of latest?.items ?? []) {
      if (it.position_id !== null) raws.set(it.position_id, { ...rawOf(it), cls: undefined, origin: PRICED_CLASSES.includes(it.asset_class) ? 'carried' : null, priceDate: null })
    }
    for (const p of state.positions) {
      if (p.is_active && !raws.has(p.id)) {
        raws.set(p.id, PRICED_CLASSES.includes(p.asset_class) ? { position_id: p.id, qty: '0', price: '0', value_ccy: null, origin: 'carried' } : { position_id: p.id, qty: null, price: null, value_ccy: '0' })
      }
    }
    const base: Detail = {
      id: state.nextId.snapshot++,
      date: body.date,
      status: 'draft',
      source: 'app',
      note: body.note ?? null,
      totals: { assets_base: '0.0000', liabilities_base: '0.0000', net_worth_base: '0.0000' },
      items: [],
      by_asset_class: [],
      by_currency: [],
      issues: [],
      previous_id: null,
      reopened: false,
    }
    const built = rebuild(base, [...raws.values()])
    state.snapshots = [...state.snapshots, built].sort((a, b) => a.date.localeCompare(b.date))
    return built
  },
  async updateSnapshot(id: number, body: S['SnapshotUpdate']): Promise<Detail> {
    await delay()
    const d = findSnapshot(id)
    requireDraft(d)
    if (state.reopenedFrom.has(id)) throw conflict('A reopened week keeps its date.')
    if (body.date === null) throw invalid('The date must not be null')
    let next: Detail = d
    if (body.date != null && body.date !== d.date) {
      const date = body.date
      if (state.snapshots.some((s) => s.id !== id && s.date === date)) throw conflict(`A snapshot for ${date} already exists`)
      const lastFinal = previousFinal('9999-12-31')
      if (lastFinal && date <= lastFinal.date) throw conflict(`The date must be after the latest final snapshot (${lastFinal.date})`)
      // Rates already stored for the date are kept; otherwise the latest known ones are copied.
      if (!state.fx.has(date)) {
        const known = [...state.fx.keys()].sort().filter((x) => x < date).pop() ?? [...state.fx.keys()].sort().pop()
        if (known) state.fx.set(date, state.fx.get(known)!.map((r) => ({ ...r, date, source: 'manual' as const })))
      }
      // Revalue at the new date's rates (422 and nothing changed when one is missing).
      next = rebuild({ ...d, date }, d.items.filter((i) => i.position_id !== null).map(rawOf))
    }
    if (body.note !== undefined) next = { ...next, note: body.note }
    state.snapshots = state.snapshots.map((s) => (s.id === id ? next : s)).sort((a, b) => a.date.localeCompare(b.date))
    return next
  },
  async deleteSnapshot(id: number): Promise<void> {
    await delay()
    findSnapshot(id) // 404 when unknown
    // A final week is deleted for good (phase 4.4), like a new week's draft.
    const original = state.reopenedFrom.get(id)
    state.reopenedFrom.delete(id)
    // A reopened week goes back to its last finalized state; a new week's draft is deleted.
    if (original) replaceSnapshot(original)
    else state.snapshots = state.snapshots.filter((x) => x.id !== id)
  },
  async upsertItems(id: number, inputs: S['SnapshotItemInput'][]): Promise<Detail> {
    await delay()
    const d = findSnapshot(id)
    requireDraft(d)
    // A reopened snapshot validates rows against the item's class, a check-in draft against the position's current class.
    const reopened = state.reopenedFrom.has(id)
    const raws = new Map<number, RawItem>(
      d.items.filter((i) => i.position_id !== null).map((i) => [i.position_id!, { ...rawOf(i), cls: reopened ? i.asset_class : undefined }]),
    )
    const seen = new Set<number>()
    // All or nothing: every row is validated before anything is stored.
    for (const input of inputs) {
      if (seen.has(input.position_id)) throw invalid(`Duplicate position_id ${input.position_id}`)
      seen.add(input.position_id)
      const p = state.positions.find((x) => x.id === input.position_id)
      if (!p) throw invalid(`Unknown position_id ${input.position_id}`)
      const existing = d.items.find((i) => i.position_id === p.id)
      const cls = reopened ? (existing?.asset_class ?? p.asset_class) : p.asset_class
      if (PRICED_CLASSES.includes(cls)) {
        if (input.qty == null || input.price == null) throw invalid(`${p.name}: qty and price are required for ${cls}`)
        checkNumber(`${p.name} qty`, input.qty, 8, 16, { nonNegative: true })
        checkNumber(`${p.name} price`, input.price, 8, 16, { nonNegative: true })
        // A changed price is typed by hand: origin "manual". Quantity-only (or same-price) writes keep the origin.
        const before = raws.get(p.id)
        const samePrice = before !== undefined && before.price !== null && compareDecimal(before.price, String(input.price)) === 0
        // A new row (added, restored, undone) is carried when its price is zero or last week's price for the position;
        // any other price was typed this week: manual. An existing row turns manual only when its price changes.
        const lastFinalPrice = previousFinal(d.date, d.id)?.items.find((i) => i.position_id === p.id)?.price ?? null
        const carriedNew = isZero(String(input.price)) || (lastFinalPrice !== null && compareDecimal(lastFinalPrice, String(input.price)) === 0)
        const origin: S['PriceOrigin'] | null = !before ? (carriedNew ? 'carried' : 'manual') : samePrice ? (before.origin ?? null) : 'manual'
        raws.set(p.id, {
          position_id: p.id,
          cls,
          qty: String(input.qty),
          price: String(input.price),
          value_ccy: null,
          origin,
          priceDate: samePrice ? (before.priceDate ?? null) : null,
        })
      } else {
        if (input.value_ccy == null) throw invalid(`${p.name}: value_ccy is required for ${cls}`)
        checkNumber(`${p.name} value_ccy`, input.value_ccy, 4, 16)
        if (cls === 'liability' && isPositive(input.value_ccy)) throw invalid(`${p.name}: a liability balance must be zero or negative`)
        raws.set(p.id, { position_id: p.id, cls, qty: null, price: null, value_ccy: String(input.value_ccy) })
      }
    }
    const next = rebuild(d, [...raws.values()])
    replaceSnapshot(next)
    return next
  },
  async deleteItem(id: number, positionId: number): Promise<Detail> {
    await delay()
    const d = findSnapshot(id)
    requireDraft(d)
    if (!d.items.some((i) => i.position_id === positionId)) throw notFound('Snapshot item')
    const next = withDerived({ ...d, items: d.items.filter((i) => i.position_id !== positionId) })
    replaceSnapshot(next)
    return next
  },
  /**
   * Fills the draft's priced rows from made-up quotes (a stand-in for MOEX, CoinGecko and Yahoo). Mirrors the server rules:
   * rows typed by hand are skipped unless listed in position_ids, an instrument with a manual source has none, one source
   * failing does not block the rest, and a failed row keeps its price.
   */
  async refreshPrices(id: number, body?: S['PriceRefreshRequest'] | null): Promise<S['PriceRefreshResult']> {
    await delay()
    const d = findSnapshot(id)
    requireDraft(d)
    const only = body?.position_ids ? new Set(body.position_ids) : null
    const quoteDate = lastWeekday(d.date)
    const raws = new Map<number, RawItem>(d.items.filter((i) => i.position_id !== null).map((i) => [i.position_id!, rawOf(i)]))
    const rows: S['PriceRefreshRow'][] = []
    let changed = false
    for (const item of d.items) {
      const pid = item.position_id
      if (pid === null || !PRICED_CLASSES.includes(item.asset_class) || (only && !only.has(pid))) continue
      const instrumentId = findPosition(pid).instrument_id
      const instrument = state.instruments.find((i) => i.id === instrumentId)
      const row = (status: S['PriceRefreshStatus'], extra: Partial<S['PriceRefreshRow']> = {}): S['PriceRefreshRow'] => ({
        position_id: pid,
        status,
        source: null,
        price: null,
        price_date: null,
        message: null,
        ...extra,
      })
      // Dates come along for every MOEX bond covered, hand-typed prices included.
      if (instrument?.asset_class === 'bond' && instrument.price_source === 'moex' && !instrument.dates_manual) {
        Object.assign(instrument, MOCK_MOEX_DATES[instrument.id])
      }
      if (!instrument || instrument.price_source === 'manual') {
        rows.push(row('no_source', { message: 'The price source is manual' }))
        continue
      }
      const source = instrument.price_source
      if (!only && item.price_origin === 'manual') {
        rows.push(row('skipped_manual', { source }))
        continue
      }
      if (state.priceFailures.delete(instrument.id)) {
        rows.push(row('failed', { source, message: `${PRICE_SOURCE_LABEL[source]}: rate limited, try again in a minute` }))
        continue
      }
      const quote = MOCK_QUOTES[instrument.id]
      if (!quote) {
        rows.push(row('failed', { source, message: `no quote on or before ${quoteDate}` }))
        continue
      }
      const price = toFixed(quote.price, 8)
      const unchanged = item.price !== null && compareDecimal(item.price, price) === 0
      const origin: S['PriceOrigin'] = quote.atFace ? 'face_value' : source
      rows.push(row(unchanged ? 'unchanged' : 'updated', { source, price, price_date: quoteDate }))
      if (!unchanged || item.price_origin !== origin || item.price_date !== quoteDate) {
        raws.set(pid, { ...raws.get(pid)!, price, origin, priceDate: quoteDate })
        changed = true
      }
    }
    const next = changed ? rebuild(d, [...raws.values()]) : d
    if (changed) replaceSnapshot(next)
    return { snapshot: fresh(next), rows }
  },
  async finalize(id: number): Promise<Detail> {
    await delay()
    const d = findSnapshot(id)
    requireDraft(d)
    const next = withDerived({ ...d, status: 'final' })
    state.reopenedFrom.delete(id)
    replaceSnapshot(next)
    return next
  },
  async reopen(id: number, body: S['SnapshotReopen']): Promise<Detail> {
    await delay()
    const d = findSnapshot(id)
    if (d.status !== 'final') throw conflict('Only a final snapshot can be reopened')
    if (!body.reason.trim()) throw invalid('A reason is required')
    if (d.items.some((i) => i.position_id === null)) throw conflict('This snapshot has per-class rows from the import and cannot be reopened')
    if (state.snapshots.some((s) => s.status === 'draft')) throw conflict('A draft already exists. Finish or discard it first.')
    state.reopenedFrom.set(id, d)
    const next = withDerived({ ...d, status: 'draft' })
    replaceSnapshot(next)
    return next
  },

  // ---------- FX rates ----------
  async fxRates(date: string): Promise<S['FxRateRead'][]> {
    await delay()
    return state.fx.get(date) ?? []
  },
  async putFxRates(date: string, inputs: S['FxRateInput'][]): Promise<S['FxRateRead'][]> {
    await delay()
    if (state.snapshots.some((s) => s.status === 'final' && s.date === date)) throw conflict(`A final snapshot exists for ${date}; its rates cannot change`)
    for (const i of inputs) {
      if (!isPositive(i.rate_to_base)) throw invalid(`${i.ccy}: the rate must be greater than zero`)
      checkNumber(`${i.ccy} rate`, i.rate_to_base, 8, 12)
    }
    const list = [...(state.fx.get(date) ?? [])]
    for (const i of inputs) {
      const rate: S['FxRateRead'] = { ccy: i.ccy, rate_to_base: toFixed(i.rate_to_base, 8), date, source: 'manual' }
      const at = list.findIndex((r) => r.ccy === i.ccy)
      if (at >= 0) list[at] = rate
      else list.push(rate)
    }
    state.fx.set(date, list)
    const draft = state.snapshots.find((s) => s.status === 'draft' && s.date === date)
    if (draft) replaceSnapshot(rebuild(draft, draft.items.filter((i) => i.position_id !== null).map(rawOf)))
    return list
  },

  async refreshFxRates(date: string): Promise<S['FxRateRead'][]> {
    await delay()
    if (cbrDown) throw new ApiError(502, { detail: 'The Central Bank could not be reached' })
    if (state.snapshots.some((s) => s.status === 'final' && s.date === date)) throw conflict(`A final snapshot exists for ${date}; its rates cannot change`)
    const known = [...state.fx.keys()].sort().filter((d) => d <= date).pop()
    const current = state.fx.get(date) ?? (known ? state.fx.get(known)! : [])
    // Plausible: the known rate nudged by a small deterministic amount per currency.
    const rates: S['FxRateRead'][] = MOCK_CURRENCIES.filter((c) => !c.is_base).map((c, i) => {
      const base = current.find((r) => r.ccy === c.code)?.rate_to_base ?? CBR_FALLBACK[c.code] ?? '1'
      const nudged = mulFixed(base, i % 2 === 0 ? '1.0025' : '0.9980', 8)
      return { ccy: c.code, rate_to_base: toFixed(nudged, 8), date, source: 'cbr' as const }
    })
    state.fx.set(date, rates)
    const draft = state.snapshots.find((s) => s.status === 'draft' && s.date === date)
    if (draft) replaceSnapshot(rebuild(draft, draft.items.filter((i) => i.position_id !== null).map(rawOf)))
    return rates
  },

  // ---------- history ----------
  /** Final snapshots, oldest first, value per class (classes without rows are left out, like the server). */
  async historyByAssetClass(): Promise<S['AssetClassHistoryPoint'][]> {
    await delay()
    return state.snapshots
      .filter((s) => s.status === 'final')
      .map((s) => ({ snapshot_id: s.id, date: s.date, by_asset_class: s.by_asset_class.map((c) => ({ ...c })) }))
  },

  /**
   * The investment portfolio, oldest first. Manual monthly points (made-up values) are dated at the last final week of their
   * month, or the month's last day, and replace that month's weekly points; weekly points are the flagged rows of every
   * final week that has position rows (the imported history is per class, so only the newest weeks qualify).
   */
  async historyInvestPortfolio(): Promise<S['InvestPortfolioPoint'][]> {
    await delay()
    const finals = state.snapshots.filter((s) => s.status === 'final')
    const manualByMonth = await manualInvestMonths()
    const manual: S['InvestPortfolioPoint'][] = [...manualByMonth].map(([month, value]) => {
      const last = finals.filter((s) => s.date.startsWith(month)).map((s) => s.date).sort().pop()
      return { date: last ?? lastDayOf(month), value_base: toFixed(value, 4), source: 'manual' as const }
    })
    const weekly: S['InvestPortfolioPoint'][] = investWeeks(manualByMonth).map((s) => ({
      date: s.date,
      value_base: toFixed(decimalSum(s.items.filter((i) => i.in_invest_portfolio).map((i) => i.value_base)), 4),
      source: 'snapshot' as const,
    }))
    return [...manual, ...weekly].sort((a, b) => a.date.localeCompare(b.date))
  },

  /**
   * The investment portfolio per asset. The server returns exactly the `snapshot` points of the invest-portfolio history;
   * the mock returns every position-level week instead, because the mock plan has manual facts for March to October and
   * would leave only two weeks for the heatmap. An asset is the position's instrument, or the position itself without one;
   * rows are summed per (asset, class of the row).
   */
  async historyInvestByAsset(): Promise<S['InvestAssetHistory']> {
    await delay()
    const positions = new Map(state.positions.map((p) => [p.id, p]))
    const instruments = new Map(state.instruments.map((i) => [i.id, i]))
    const assets = new Map<string, S['InvestAsset']>()
    const weeks: S['InvestAssetWeek'][] = positionWeeks().map((s) => {
      const sums = new Map<string, { key: string; asset_class: S['AssetClass']; values: string[] }>()
      for (const item of s.items.filter((i) => i.in_invest_portfolio)) {
        const position = positions.get(item.position_id!)!
        const instrument = position.instrument_id == null ? undefined : instruments.get(position.instrument_id)
        const key = instrument ? `instrument:${instrument.id}` : `position:${position.id}`
        if (!assets.has(key)) {
          assets.set(key, { key, name: instrument?.name ?? position.name, ticker: instrument?.ticker ?? null, asset_class: instrument?.asset_class ?? position.asset_class })
        }
        const slot = `${key}|${item.asset_class}`
        const cur = sums.get(slot) ?? { key, asset_class: item.asset_class, values: [] }
        cur.values.push(item.value_base)
        sums.set(slot, cur)
      }
      return { snapshot_id: s.id, date: s.date, assets: [...sums.values()].map((v) => ({ key: v.key, asset_class: v.asset_class, value_base: toFixed(decimalSum(v.values), 4) })) }
    })
    return { assets: [...assets.values()], weeks }
  },
}
