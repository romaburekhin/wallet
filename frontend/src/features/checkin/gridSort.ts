import type { components } from '@/api/schema'
import { compareDecimal, decimalAbs, decimalMul, decimalSub, divideDecimal, isZero, percentOf } from '@/lib/money'

type Item = components['schemas']['SnapshotItemRead']

export type SortKey = 'name' | 'counterparty' | 'ticker' | 'matures' | 'bank' | 'ccy' | 'balance' | 'qty' | 'price' | 'value' | 'last' | 'change' | 'rub'
export type SortDir = 'asc' | 'desc'
export interface Sort {
  key: SortKey
  dir: SortDir
}

/** Every block starts sorted by bank, then name. */
export const DEFAULT_SORT: Sort = { key: 'bank', dir: 'asc' }

const SORT_KEYS: SortKey[] = ['name', 'counterparty', 'ticker', 'matures', 'bank', 'ccy', 'balance', 'qty', 'price', 'value', 'last', 'change', 'rub']
const storageKey = (id: string) => `wallet.checkin.sort.${id}`

/** The block's remembered sort, or the default when nothing valid is stored or storage is unavailable. */
export function loadSort(id: string | undefined): Sort {
  if (!id) return DEFAULT_SORT
  try {
    const raw = window.localStorage.getItem(storageKey(id))
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (typeof parsed === 'object' && parsed !== null && 'key' in parsed && 'dir' in parsed) {
      const { key, dir } = parsed as { key: unknown; dir: unknown }
      if (SORT_KEYS.includes(key as SortKey) && (dir === 'asc' || dir === 'desc')) return { key: key as SortKey, dir }
    }
  } catch {
    /* storage blocked or the value is garbage: fall back to the default */
  }
  return DEFAULT_SORT
}

export function saveSort(id: string | undefined, sort: Sort): void {
  if (!id) return
  try {
    window.localStorage.setItem(storageKey(id), JSON.stringify(sort))
  } catch {
    /* storage blocked or full: the choice just is not remembered */
  }
}

const TEXT_KEYS: SortKey[] = ['name', 'counterparty', 'ticker', 'bank', 'ccy']

/** ISO dates: compared as plain strings. */
const DATE_KEYS: SortKey[] = ['matures']

/** What a column header click does: the same column flips its direction; another column starts ascending for text and dates (nearest first) and descending for numbers (biggest first, like the Review tables). */
export function nextSort(current: Sort, key: SortKey): Sort {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: TEXT_KEYS.includes(key) || DATE_KEYS.includes(key) ? 'asc' : 'desc' }
}

export type Change = { kind: 'none' } | { kind: 'new' } | { kind: 'delta'; delta: string; percent: string | null }

/**
 * This week's value minus last week's, in the row's currency (balances: value_ccy; securities: value_ccy = qty x price).
 * `new`: no row last week. `none`: nothing to compare with (no position-level last week, or the currency changed).
 */
export function changeOf(item: Item, before: Item | undefined, hasPrevious: boolean): Change {
  if (!hasPrevious) return { kind: 'none' }
  if (!before) return { kind: 'new' }
  if (before.ccy !== item.ccy) return { kind: 'none' }
  const delta = decimalSub(item.value_ccy, before.value_ccy)
  const percent = isZero(before.value_ccy) || isZero(delta) ? null : percentOf(delta, decimalAbs(before.value_ccy), 1)
  return { kind: 'delta', delta, percent }
}

/**
 * The row's change in its own currency, converted to RUB at this week's rate (value_base / value_ccy, or last week's when
 * the balance is now zero). The sort key for Change: rows in different currencies compare in RUB, and an FX move alone
 * never turns a shown -¥47 into a RUB gain.
 */
export function changeInBase(item: Item, before: Item, delta: string): string {
  if (isZero(delta)) return '0'
  const [base, ccy] = isZero(item.value_ccy) ? [before.value_base, before.value_ccy] : [item.value_base, item.value_ccy]
  if (isZero(ccy)) return '0'
  return decimalMul(delta, divideDecimal(base, ccy, 10))
}

export type ChangedField = 'qty' | 'price' | 'value'

const differs = (a: string | null | undefined, b: string | null | undefined) => compareDecimal(a ?? '0', b ?? '0') !== 0

/**
 * The cells whose saved value differs from last week's row: balance, quantity, price. A row with no last week is new,
 * so all of its cells count. With no position-level last week at all there is nothing to compare and nothing is marked.
 */
export function changedFields(item: Item, before: Item | undefined, hasPrevious: boolean): ReadonlySet<ChangedField> {
  if (!hasPrevious) return new Set()
  if (!before || before.ccy !== item.ccy) return new Set<ChangedField>(['qty', 'price', 'value'])
  const out = new Set<ChangedField>()
  if (differs(item.qty, before.qty)) out.add('qty')
  if (differs(item.price, before.price)) out.add('price')
  if (differs(item.value_ccy, before.value_ccy)) out.add('value')
  return out
}

/** What a row is compared on. `null`: the row has no value in that column (it sorts last either way). */
export interface SortRow {
  id: number
  name: string
  counterparty: string
  ticker: string
  matures: string | null
  bank: string
  ccy: string
  balance: string | null
  qty: string | null
  price: string | null
  value: string | null
  last: string | null
  change: string | null
  rub: string | null
}

const text = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })

/** Empty values go last in either direction; text compares by locale, ISO dates as strings, numbers as exact decimals. */
function compareKey(a: SortRow, b: SortRow, key: SortKey): { empty: boolean; order: number } {
  const x = a[key]
  const y = b[key]
  const xe = x === null || x === ''
  const ye = y === null || y === ''
  if (xe || ye) return { empty: true, order: xe === ye ? 0 : xe ? 1 : -1 }
  if (DATE_KEYS.includes(key)) return { empty: false, order: x < y ? -1 : x > y ? 1 : 0 }
  return { empty: false, order: TEXT_KEYS.includes(key) ? text(x, y) : compareDecimal(x, y) }
}

/** The chosen column first (in its direction), then bank, then name (always ascending), then the row id. */
export function compareRows(a: SortRow, b: SortRow, sort: Sort): number {
  const primary = compareKey(a, b, sort.key)
  if (primary.order !== 0) return primary.empty || sort.dir === 'asc' ? primary.order : -primary.order
  for (const key of ['bank', 'name'] as const) {
    if (key === sort.key) continue
    const o = compareKey(a, b, key).order
    if (o !== 0) return o
  }
  return a.id - b.id
}
