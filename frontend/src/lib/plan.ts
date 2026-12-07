// Plan vs actual helpers. Percent <-> fraction conversion is string/decimal math only ("15" <-> "0.15"),
// never floats; differences and percents come from the exact decimal helpers in money.ts.
import type { components } from '@/api/schema'
import { compareDecimal, decimalMul, decimalSub, formatPercent, isZero, percentOf } from '@/lib/money'
import { groupedDecimal } from '@/lib/groupedInput'
import { parseDecimalInput, plainDecimal } from '@/lib/numberInput'

type S = components['schemas']
export type PlanRow = S['PlanMonthRow']
export type PlanRead = S['PlanRead']
export type PlanParams = S['PlanParams']

export const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** Moves the decimal point of a plain decimal string: places > 0 multiplies by 10^places, < 0 divides. Exact. */
export function shiftDecimal(value: string, places: number): string {
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(value.trim())
  if (!m || (m[2] === '' && !m[3])) throw new Error(`Invalid decimal string: ${JSON.stringify(value)}`)
  const [, sign, int, frac = ''] = m
  let digits = int + frac
  let point = int.length + places
  if (point < 0) {
    digits = '0'.repeat(-point) + digits
    point = 0
  }
  if (point > digits.length) digits = digits.padEnd(point, '0')
  const intPart = digits.slice(0, point).replace(/^0+/, '') || '0'
  const fracPart = digits.slice(point)
  const out = `${intPart}${fracPart ? `.${fracPart}` : ''}`
  return isZero(out) ? '0' : `${sign}${out}`
}

/** "15" -> "0.15" */
export function percentToFraction(percent: string): string {
  return plainDecimal(shiftDecimal(percent, -2))
}

/** "0.15" or "0.150000" -> "15" */
export function fractionToPercent(fraction: string): string {
  return plainDecimal(shiftDecimal(fraction, 2))
}

/** Tax of 13 percent is stored as the share kept: "13" -> "0.87". */
export function taxPercentToFactor(taxPercent: string): string {
  return plainDecimal(decimalSub('1', percentToFraction(taxPercent)))
}

/** "0.87" -> "13"; a factor of 1 is no tax: "0". */
export function taxFactorToPercent(factor: string): string {
  return fractionToPercent(decimalSub('1', factor))
}

export interface PlanForm {
  start: string
  ratePercent: string
  taxPercent: string
  contribution: string
}

export function planToForm(plan: PlanParams): PlanForm {
  return {
    start: groupedDecimal(String(plan.start_value)),
    ratePercent: fractionToPercent(String(plan.annual_rate)),
    taxPercent: taxFactorToPercent(String(plan.tax_factor)),
    contribution: groupedDecimal(String(plan.monthly_contribution)),
  }
}

type Parsed = { ok: true; value: string } | { ok: false; error: string }

const placesOf = (v: string) => (v.split('.')[1] ?? '').length

function amount(label: string, text: string, maxPlaces: number): Parsed {
  const p = parseDecimalInput(text)
  if (!p.ok) return { ok: false, error: `${label}: ${p.error}` }
  if (p.value.startsWith('-')) return { ok: false, error: `${label} cannot be negative.` }
  if (placesOf(p.value) > maxPlaces) return { ok: false, error: `${label} allows at most ${maxPlaces} decimal places.` }
  return p
}

function percent(label: string, text: string, max: string): Parsed {
  const p = amount(label, text, 4)
  if (!p.ok) return p
  if (compareDecimal(p.value, max) > 0) return { ok: false, error: `${label} cannot be above ${max}%.` }
  return p
}

/** Parses the form text into the API body; the first problem is returned as a message. */
export function parsePlanForm(form: PlanForm): { ok: true; params: PlanParams } | { ok: false; error: string } {
  const start = amount('Start value', form.start, 4)
  if (!start.ok) return start
  const rate = percent('Annual rate', form.ratePercent, '100')
  if (!rate.ok) return rate
  const tax = percent('Tax on interest', form.taxPercent, '100')
  if (!tax.ok) return tax
  const contribution = amount('Monthly contribution', form.contribution, 4)
  if (!contribution.ok) return contribution
  return {
    ok: true,
    params: {
      start_value: start.value,
      annual_rate: percentToFraction(rate.value),
      tax_factor: taxPercentToFactor(tax.value),
      monthly_contribution: contribution.value,
    },
  }
}

/** The current inputs of a month row, in the shape the API replaces as a whole. */
export function monthInputs(row: PlanRow): S['PlanMonthUpdate'] {
  return {
    contribution: row.contribution_overridden ? row.contribution : null,
    portfolio_fact: row.portfolio_fact_source === 'manual' ? row.portfolio_fact : null,
  }
}

/** Percent of `diff` against `base` as "+30.5%"; null when the base is zero. */
export function diffPercentText(diff: string, base: string): string | null {
  if (isZero(base)) return null
  return formatPercent(percentOf(diff, base), true)
}

/** Text colour class for a difference: green above zero, red below, muted at zero (the exact decimal sign decides). */
export function toneOf(diff: string): string {
  const sign = compareDecimal(diff, '0')
  return sign > 0 ? 'text-positive' : sign < 0 ? 'text-negative' : 'text-muted-foreground'
}

/** annualized_yield (a fraction) as "15.7%". */
export function yieldText(fraction: string): string {
  return formatPercent(fractionToPercent(fraction))
}

/** The plan year to open: the year of the latest final snapshot when it has a plan, else the newest plan. */
export function defaultPlanYear(plans: PlanRead[], latestFinalDate: string | undefined): number | undefined {
  if (!plans.length) return undefined
  const snapshotYear = latestFinalDate ? Number(latestFinalDate.slice(0, 4)) : undefined
  if (snapshotYear !== undefined && plans.some((p) => p.year === snapshotYear)) return snapshotYear
  return Math.max(...plans.map((p) => p.year))
}

export type PlanMetric = 'portfolio' | 'interest'

/** What the chart and its tooltip compare for a month: the plan value, the actual (null without a fact) and their difference. */
export function metricOf(row: PlanRow, metric: PlanMetric): { plan: string; actual: string | null; diff: string | null } {
  const plan = metric === 'portfolio' ? row.plan_end : row.plan_interest
  const actual = metric === 'portfolio' ? row.portfolio_fact : row.interest_fact
  const given = metric === 'portfolio' ? row.portfolio_diff : row.interest_diff
  return { plan, actual, diff: actual === null ? null : (given ?? decimalSub(actual, plan)) }
}

/**
 * Where a table month stands against `today` (an ISO date) for the plan `year`: the current calendar month is "current",
 * later months (every month of a later year) are "future", everything else "past".
 */
export function monthPhase(year: number, month: number, today: string): 'past' | 'current' | 'future' {
  const key = year * 12 + month
  const now = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7))
  return key === now ? 'current' : key > now ? 'future' : 'past'
}

/** The yearly rate the plan really earns after tax, as a fraction: annual_rate x tax_factor ("0.12" x "0.87" -> "0.1044"). */
export function effectiveRate(plan: Pick<PlanParams, 'annual_rate' | 'tax_factor'>): string {
  return decimalMul(String(plan.annual_rate), String(plan.tax_factor))
}

/** Colour class for an actual yield against the plan's effective rate: green at or above, red below. */
export function yieldTone(annualizedYield: string, rate: string): string {
  return compareDecimal(annualizedYield, rate) >= 0 ? 'text-positive' : 'text-negative'
}
