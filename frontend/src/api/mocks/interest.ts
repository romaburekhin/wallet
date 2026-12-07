// Mock of the interest-entry endpoints (income categories, payouts, suggested bank rate, year summary). It follows the
// rules in the contract: value_base = amount x rate rounded half up to 4 places (the amount itself in RUB), a month's
// interest is the sum of its entries (no entries: no value), and the plan-vs-actual mock reads its sums from here.
// Every number is made up.
import type { components } from '../schema'
import { ApiError } from '../errors'
import { compareDecimal, decimalSum } from '../../lib/money'
import { MOCK_CURRENCIES } from './data'
import { decimalPlaces, integerDigits, isPositive, mulFixed, toFixed } from './decimal'

type S = components['schemas']
type Category = Omit<S['IncomeCategoryRead'], 'entry_count'>
type Entry = Omit<S['InterestEntryRead'], 'category_name' | 'value_base'> & { value_base: string }

const BASE = 'RUB'

/** Stored FX rates the suggestion falls back on (the real server reads `fx_rates`). */
const seedFallback = (): Record<string, { date: string; rate: string }> => ({
  CNY: { date: '2026-01-01', rate: '11.2' },
  USD: { date: '2026-01-01', rate: '90.5' },
  EUR: { date: '2026-01-01', rate: '98.3' },
})
let FX_FALLBACK = seedFallback()

interface InterestState {
  categories: Category[]
  entries: Entry[]
  nextCategoryId: number
  nextEntryId: number
}

const entry = (id: number, date: string, category_id: number, amount: string, ccy: string, rate: string | null, note: string | null = null): Entry => ({
  id,
  date,
  category_id,
  amount: toFixed(amount, 4),
  ccy,
  rate: rate === null ? null : toFixed(rate, 8),
  value_base: rate === null ? toFixed(amount, 4) : mulFixed(amount, rate, 4),
  note,
})

function seed(): InterestState {
  const categories: Category[] = [
    { id: 1, name: 'Coupons', default_ccy: 'RUB' },
    { id: 2, name: 'Dividends', default_ccy: 'RUB' },
    { id: 3, name: 'CNY deposit', default_ccy: 'CNY' },
    { id: 4, name: 'RUB deposit', default_ccy: 'RUB' },
    { id: 5, name: 'Imported', default_ccy: 'RUB' },
  ]
  const IMPORTED = 5
  // March to October as one imported entry each (as the migration makes them); July has a dividend on top; November is
  // split by category. The monthly sums are the ones the mock plan always had.
  const imported: [string, string, string][] = [
    ['2026-03-31', '9876.5', '=9000+876.5'],
    ['2026-04-30', '10250', ''],
    ['2026-05-31', '10480.25', ''],
    ['2026-06-30', '11020', ''],
    ['2026-07-31', '10000.75', ''],
    ['2026-08-31', '12010', ''],
    ['2026-09-30', '12390.5', ''],
    ['2026-10-31', '12800', ''],
  ]
  const entries: Entry[] = imported.map(([date, amount, note], i) => entry(i + 1, date, IMPORTED, amount, 'RUB', null, note || null))
  entries.push(
    entry(9, '2026-07-15', 2, '1500', 'RUB', null),
    entry(10, '2026-11-03', 1, '2000', 'RUB', null),
    entry(11, '2026-11-05', 3, '100', 'CNY', '11.5', 'Deposit payout'),
  )
  return { categories, entries, nextCategoryId: 6, nextEntryId: 12 }
}

let state = seed()
export function resetInterestState() {
  state = seed()
  FX_FALLBACK = seedFallback()
}
/** Demo removal: no entries, and only the five seeded categories (anything the visitor added is gone). */
export function clearInterestState() {
  state = { ...seed(), entries: [], nextEntryId: 1 }
  FX_FALLBACK = {}
}

const invalid = (detail: string) => new ApiError(422, { detail })
const missing = (what: string) => new ApiError(404, { detail: `${what} not found` })

const yearOf = (date: string) => Number(date.slice(0, 4))
const monthOf = (date: string) => Number(date.slice(5, 7))
const byDateThenId = (a: Entry, b: Entry) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id)

function read(e: Entry): S['InterestEntryRead'] {
  const category = state.categories.find((c) => c.id === e.category_id)
  return { ...e, category_name: category?.name ?? '' }
}

/** Month (1-12) to the sum of its entries' RUB values, for months that have entries. The plan-vs-actual mock calls this. */
export function monthInterest(year: number): Map<number, string> {
  const sums = new Map<number, string>()
  for (const e of state.entries) {
    if (yearOf(e.date) !== year) continue
    const month = monthOf(e.date)
    sums.set(month, decimalSum([sums.get(month) ?? '0', e.value_base]))
  }
  for (const [month, sum] of sums) sums.set(month, toFixed(sum, 4))
  return sums
}

function checkEntry(body: S['InterestEntryWrite']): Entry {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)) throw invalid('date: not a valid date')
  if (!state.categories.some((c) => c.id === body.category_id)) throw invalid('category_id: unknown category')
  if (!MOCK_CURRENCIES.some((c) => c.code === body.ccy)) throw invalid(`ccy: unknown currency ${body.ccy}`)
  const amountText = String(body.amount).trim()
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(amountText)) throw invalid('amount: not a valid number')
  if (decimalPlaces(amountText) > 4) throw invalid('amount: at most 4 decimal places')
  if (integerDigits(amountText) > 16) throw invalid('amount: at most 16 digits before the decimal point') // NUMERIC(20,4)
  if (body.note && body.note.length > 500) throw invalid('note: at most 500 characters')
  const rateText = body.rate === null || body.rate === undefined ? null : String(body.rate).trim()
  if (body.ccy === BASE) {
    if (rateText !== null) throw invalid('rate: must be empty for the base currency')
    return entry(0, body.date, body.category_id, amountText, BASE, null, body.note ?? null)
  }
  if (rateText === null) throw invalid(`rate: required for ${body.ccy}`)
  if (!/^\d+\.?\d*$|^\.\d+$/.test(rateText) || !isPositive(rateText)) throw invalid('rate: must be a positive number')
  if (decimalPlaces(rateText) > 8) throw invalid('rate: at most 8 decimal places')
  if (integerDigits(rateText) > 12) throw invalid('rate: at most 12 digits before the decimal point') // NUMERIC(20,8)
  return entry(0, body.date, body.category_id, amountText, body.ccy, rateText, body.note ?? null)
}

export function makeInterestApi(delay: () => Promise<void>) {
  return {
    async incomeCategories(): Promise<S['IncomeCategoryRead'][]> {
      await delay()
      return state.categories
        .map((c) => ({ ...c, entry_count: state.entries.filter((e) => e.category_id === c.id).length }))
        .sort((a, b) => a.name.localeCompare(b.name))
    },
    async createIncomeCategory(body: S['IncomeCategoryCreate']): Promise<S['IncomeCategoryRead']> {
      await delay()
      const name = body.name.trim()
      if (name.length < 1 || name.length > 60) throw invalid('name: must be 1 to 60 characters')
      if (!MOCK_CURRENCIES.some((c) => c.code === body.default_ccy)) throw invalid(`default_ccy: unknown currency ${body.default_ccy}`)
      if (state.categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
        throw new ApiError(409, { detail: `A category named "${name}" already exists` })
      }
      const category: Category = { id: state.nextCategoryId++, name, default_ccy: body.default_ccy }
      state.categories.push(category)
      return { ...category, entry_count: 0 }
    },
    async interestEntries(year: number, month?: number | null): Promise<S['InterestEntryRead'][]> {
      await delay()
      return state.entries
        .filter((e) => yearOf(e.date) === year && (month === undefined || month === null || monthOf(e.date) === month))
        .sort(byDateThenId)
        .map(read)
    },
    async createInterestEntry(body: S['InterestEntryWrite']): Promise<S['InterestEntryRead']> {
      await delay()
      const created = { ...checkEntry(body), id: state.nextEntryId++ }
      state.entries.push(created)
      return read(created)
    },
    async updateInterestEntry(id: number, body: S['InterestEntryWrite']): Promise<S['InterestEntryRead']> {
      await delay()
      const index = state.entries.findIndex((e) => e.id === id)
      if (index < 0) throw missing('Interest entry')
      state.entries[index] = { ...checkEntry(body), id }
      return read(state.entries[index])
    },
    async deleteInterestEntry(id: number): Promise<void> {
      await delay()
      const index = state.entries.findIndex((e) => e.id === id)
      if (index < 0) throw missing('Interest entry')
      state.entries.splice(index, 1)
    },
    async suggestedRate(ccy: string, date: string): Promise<S['SuggestedRate']> {
      await delay()
      if (ccy === BASE) throw invalid('ccy: the base currency has no rate')
      const ofCcy = state.entries.filter((e) => e.ccy === ccy && e.rate !== null).sort(byDateThenId)
      const before = ofCcy.filter((e) => e.date <= date)
      if (before.length) return { rate: before[before.length - 1].rate!, source: 'entry' }
      const stored = FX_FALLBACK[ccy]
      if (stored && stored.date <= date) return { rate: toFixed(stored.rate, 8), source: 'fx_rate' } // on or before the date only
      const after = ofCcy.find((e) => e.date > date)
      if (after) return { rate: after.rate!, source: 'entry' }
      throw missing('Rate')
    },
    async interestSummary(year: number): Promise<S['InterestSummary']> {
      await delay()
      const inYear = state.entries.filter((e) => yearOf(e.date) === year)
      const sumOf = (list: Entry[]) => toFixed(decimalSum(list.map((e) => e.value_base)), 4)
      const monthly = (list: Entry[]) =>
        Array.from({ length: 12 }, (_, i) => {
          const inMonth = list.filter((e) => monthOf(e.date) === i + 1)
          return inMonth.length ? sumOf(inMonth) : null
        })
      const rows = state.categories
        .filter((c) => inYear.some((e) => e.category_id === c.id))
        .map((c) => {
          const own = inYear.filter((e) => e.category_id === c.id)
          return { category_id: c.id, category_name: c.name, months: monthly(own), total: sumOf(own) }
        })
        .sort((a, b) => compareDecimal(b.total, a.total) || a.category_name.localeCompare(b.category_name))
      return { year, rows, month_totals: monthly(inYear), total: sumOf(inYear) }
    },
  }
}
