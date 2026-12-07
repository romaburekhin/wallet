// Mock of the phase 4 plan endpoints. The planned path uses the contract's formulas in exact decimals (BigInt through
// the decimal helpers, 20 fraction digits carried, rounded to 4 places only on output): the real server does the same.
import type { components } from '../schema'
import { ApiError } from '../errors'
import { compareDecimal, decimalSub, decimalSum, divideDecimal, isZero } from '../../lib/money'
import { decimalPlaces, integerDigits, mulFixed, toFixed } from './decimal'
import { monthInterest } from './interest'

type S = components['schemas']
type Row = S['PlanMonthRow']
type Plan = S['PlanRead']

interface MonthInput {
  contribution: string | null
  portfolio_fact: string | null
}

const CARRY = 20
const emptyInput = (): MonthInput => ({ contribution: null, portfolio_fact: null })
const key = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`

/**
 * Investment-portfolio value of the last final snapshot dated in a month, by "YYYY-MM". The real server derives this
 * from the snapshots; the mock keeps it fixed (the mock snapshot history has no 2026-11-16 week).
 */
const seedFacts = (): Record<string, { date: string; value: string }> => ({
  '2026-11': { date: '2026-11-16', value: '1654321.09' },
})
let SNAPSHOT_FACTS = seedFacts()

interface PlanState {
  params: Plan
  months: Map<number, MonthInput>
}

function seed(): Map<number, PlanState> {
  const plans = new Map<number, PlanState>()
  const portfolio = ['1134500.5', '1201300.25', '1265000', '1330450.75', '1402100', '1478990.4', '1552300', '1598765.2'] // Mar-Oct, made up
  const months = new Map<number, MonthInput>()
  const at = (m: number) => months.get(m) ?? emptyInput()
  months.set(1, { ...at(1), contribution: '0.0000' })
  portfolio.forEach((v, i) => months.set(i + 3, { ...at(i + 3), portfolio_fact: toFixed(v, 4) }))
  plans.set(2026, {
    params: { year: 2026, start_value: '1000000.0000', annual_rate: '0.120000', tax_factor: '1.000000', monthly_contribution: '50000.0000' },
    months,
  })
  plans.set(2027, {
    params: { year: 2027, start_value: '2000000.0000', annual_rate: '0.100000', tax_factor: '0.870000', monthly_contribution: '60000.0000' },
    months: new Map(),
  })
  return plans
}

let plans = seed()
export function resetPlanState() {
  plans = seed()
  SNAPSHOT_FACTS = seedFacts()
}
/** Demo removal: no plans at all. */
export function clearPlanState() {
  plans = new Map()
  SNAPSHOT_FACTS = {}
}

const notFound = () => new ApiError(404, { detail: 'Plan not found' })
const invalid = (detail: string) => new ApiError(422, { detail })

/** Manual value if set, else the snapshot value. */
function factOf(year: number, month: number): string | null {
  return plans.get(year)?.months.get(month)?.portfolio_fact ?? SNAPSHOT_FACTS[key(year, month)]?.value ?? null
}

function numeric(label: string, value: string | number | null | undefined, scale: number): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) throw invalid(`${label}: not a valid number`)
  if (decimalPlaces(text) > scale) throw invalid(`${label}: at most ${scale} decimal places`)
  return toFixed(text, scale)
}

function compute(year: number): S['PlanVsActual'] {
  const state = plans.get(year)
  if (!state) throw notFound()
  const { params } = state
  const interestByMonth = monthInterest(year) // the sum of each month's interest entries; a month without entries has none
  const rows: Row[] = []
  let start = toFixed(params.start_value, CARRY)
  for (let month = 1; month <= 12; month++) {
    const input = state.months.get(month) ?? emptyInput()
    const contribution = input.contribution ?? toFixed(params.monthly_contribution, 4)
    const overridden = input.contribution !== null // its own stored value, even when equal to the default
    // interest = start * rate / 12 * tax_factor: the products are exact, the division is carried to 20 places.
    const product = mulFixed(mulFixed(start, params.annual_rate, CARRY + 6), params.tax_factor, CARRY + 12)
    const interest = divideDecimal(product, '12', CARRY)
    const end = toFixed(decimalSum([start, contribution, interest]), CARRY)
    const manual = input.portfolio_fact
    const snap = SNAPSHOT_FACTS[key(year, month)]
    const fact = manual ?? snap?.value ?? null
    const planEnd = toFixed(end, 4)
    const planInterest = toFixed(interest, 4)
    const prev = month === 1 ? factOf(year - 1, 12) : factOf(year, month - 1)
    const interestFact = interestByMonth.get(month) ?? null
    const rawYield =
      interestFact !== null && prev !== null && !isZero(prev) ? divideDecimal(mulFixed(interestFact, 12, 4), prev, 6) : null
    // A Ratio holds at most 6 integer digits: a typo-sized divisor gives null, like the server.
    const yieldValue = rawYield !== null && integerDigits(rawYield) <= 6 ? rawYield : null
    rows.push({
      month,
      plan_start: toFixed(start, 4),
      contribution: toFixed(contribution, 4),
      contribution_overridden: overridden,
      plan_interest: planInterest,
      plan_end: planEnd,
      portfolio_fact: fact === null ? null : toFixed(fact, 4),
      portfolio_fact_source: fact === null ? null : manual !== null ? 'manual' : 'snapshot',
      fact_date: fact !== null && manual === null && snap ? snap.date : null,
      portfolio_diff: fact === null ? null : toFixed(decimalSub(fact, planEnd), 4),
      interest_fact: interestFact,
      interest_diff: interestFact === null ? null : toFixed(decimalSub(interestFact, planInterest), 4),
      annualized_yield: yieldValue,
    })
    start = end
  }
  const withFact = rows.filter((r) => r.portfolio_fact !== null)
  return {
    plan: { ...params },
    months: rows,
    total_contributions: toFixed(decimalSum(rows.map((r) => r.contribution)), 4),
    total_plan_interest: toFixed(decimalSum(rows.map((r) => r.plan_interest)), 4),
    total_interest_fact: toFixed(decimalSum(rows.flatMap((r) => (r.interest_fact === null ? [] : [r.interest_fact]))), 4),
    latest_fact_month: withFact.length ? withFact[withFact.length - 1].month : null,
  }
}

export function makePlanApi(delay: () => Promise<void>) {
  return {
    async plans(): Promise<Plan[]> {
      await delay()
      return [...plans.values()].map((p) => ({ ...p.params })).sort((a, b) => a.year - b.year)
    },
    async plan(year: number): Promise<Plan> {
      await delay()
      const p = plans.get(year)
      if (!p) throw notFound()
      return { ...p.params }
    },
    async putPlan(year: number, body: S['PlanParams']): Promise<Plan> {
      await delay()
      if (year < 2000 || year > 2100) throw invalid('Year must be between 2000 and 2100')
      const start_value = numeric('start_value', body.start_value, 4)
      const annual_rate = numeric('annual_rate', body.annual_rate, 6)
      const tax_factor = numeric('tax_factor', body.tax_factor, 6)
      const monthly_contribution = numeric('monthly_contribution', body.monthly_contribution, 4)
      if (start_value === null || annual_rate === null || tax_factor === null || monthly_contribution === null) {
        throw invalid('All plan parameters are required')
      }
      for (const [label, v] of [['annual_rate', annual_rate], ['tax_factor', tax_factor]]) {
        if (compareDecimal(v, '0') < 0 || compareDecimal(v, '1') > 0) throw invalid(`${label}: must be between 0 and 1`)
      }
      const params: Plan = { year, start_value, annual_rate, tax_factor, monthly_contribution }
      // Month inputs are kept when the parameters are replaced.
      plans.set(year, { params, months: plans.get(year)?.months ?? new Map() })
      return { ...params }
    },
    async deletePlan(year: number): Promise<void> {
      await delay()
      if (!plans.delete(year)) throw notFound()
    },
    async putPlanMonth(year: number, month: number, body: S['PlanMonthUpdate']): Promise<S['PlanVsActual']> {
      await delay()
      const state = plans.get(year)
      if (!state) throw notFound()
      if (!Number.isInteger(month) || month < 1 || month > 12) throw invalid('Month must be between 1 and 12')
      state.months.set(month, {
        contribution: numeric('contribution', body.contribution, 4),
        portfolio_fact: numeric('portfolio_fact', body.portfolio_fact, 4),
      })
      return compute(year)
    },
    async planVsActual(year: number): Promise<S['PlanVsActual']> {
      await delay()
      return compute(year)
    },
  }
}
