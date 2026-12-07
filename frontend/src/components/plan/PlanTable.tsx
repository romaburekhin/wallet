import { useState, type ReactNode } from 'react'
import type { components } from '@/api/schema'
import { localToday } from '@/lib/dates'
import { compareDecimal, decimalAbs, decimalSum, formatMoney, formatMonthDay, formatNumber, isZero, percentOf } from '@/lib/money'
import { MONTH_LABELS, diffPercentText, effectiveRate, monthInputs, monthPhase, toneOf, yieldText, yieldTone, type PlanParams, type PlanRow } from '@/lib/plan'
import { cn } from '@/lib/utils'
import { CELL_BUTTON, EditableMoney } from './EditableMoney'

type Update = components['schemas']['PlanMonthUpdate']

/** The latest saved change, kept so one click can put the month's previous inputs back. */
interface LastChange {
  year: number | undefined
  month: number
  /** The month's three inputs before the change: the API replaces a month as a whole. */
  previous: Update
  description: string
}

const FIELD_NAMES: Record<keyof Update, string> = { contribution: 'contribution', portfolio_fact: 'actual' }

/** What a save changed, in words; null when nothing visible changed. `previous` is the month's inputs before the save. */
function describeChange(row: PlanRow, previous: Update, patch: Partial<Update>): string | null {
  const key = (Object.keys(patch) as (keyof Update)[])[0]
  if (!key) return null
  const stored = key === 'contribution' ? (previous.contribution ?? row.contribution) : previous[key]
  const before = stored === null || stored === undefined ? null : String(stored)
  const patched = patch[key]
  const after = patched === null || patched === undefined ? null : String(patched)
  const label = `${MONTH_LABELS[row.month - 1]} ${FIELD_NAMES[key]}`
  if (after === null) return before === null ? null : `${label}: ${formatNumber(before, 4)} cleared`
  if (before === null) return `${label}: set to ${formatNumber(after, 4)}`
  if (compareDecimal(before, after) === 0) return null
  return `${label}: ${formatNumber(before, 4)} \u2192 ${formatNumber(after, 4)}`
}

/** The save callback may hand back the month's inputs from before the save (see useSavePlanMonth). */
function previousOf(result: unknown): Update | null {
  const previous = (result as { previous?: Update } | null | undefined)?.previous
  return previous && typeof previous === 'object' ? previous : null
}

/** Plain grouped digits: the group headers ("Plan, ₽", "Actual, ₽") name the currency. */
const money = (v: string) => formatMoney(v, 'RUB', { digits: 0, symbol: false })
const signedMoney = (v: string) => formatMoney(v, 'RUB', { digits: 0, signed: true, symbol: false })

/** The vertical rule between the Plan and the Actual group, on the first Actual column of every row. */
const DIVIDER = 'border-l border-foreground/25'

/** The diff bar's box; the Total row reserves the same width so its numbers line up with the rows above. */
const BAR_BOX = 'h-1.5 w-10 shrink-0'

/** One plain value on the same line box as an editable one (a button with the same padding), so a row never changes height. */
const Plain = ({ children, className, title }: { children: ReactNode; className?: string; title?: string }) => (
  <span title={title} className={cn('inline-block h-6 py-0.5 align-middle leading-5', className)}>
    {children}
  </span>
)

/** An empty cell stays visually blank; screen readers still hear that there is no value. */
function Blank() {
  return (
    <Plain>
      <span className="sr-only">no value</span>
    </Plain>
  )
}

/** Amount with the share of the plan next to it on the same line: "+12,345 (+3.1%)", the share muted. */
function Diff({ diff, base }: { diff: string | null; base?: string }) {
  if (diff === null) return <Blank />
  const pct = base === undefined ? null : diffPercentText(diff, base)
  return (
    <Plain className={toneOf(diff)}>
      {signedMoney(diff)}
      {pct && <span className="ml-1 text-xs text-muted-foreground">({pct})</span>}
    </Plain>
  )
}

/**
 * Decorative bar centred at zero: green to the right for a gain, red to the left for a loss, its length the share of the
 * year's largest |difference| (so the largest month fills its half). Hidden from screen readers; the number says it all.
 */
function DiffBar({ diff, max }: { diff: string; max: string }) {
  const zero = isZero(diff) || isZero(max)
  const width = zero ? '0' : percentOf(decimalAbs(diff), max, 1)
  const positive = compareDecimal(diff, '0') > 0
  const fill = (side: 'positive' | 'negative') => (
    <span className="relative h-full w-1/2">
      {!zero && (side === 'positive') === positive && (
        <span
          data-diff-bar={side}
          data-bar-width={width}
          className={cn('absolute inset-y-0', side === 'positive' ? 'left-0 bg-positive' : 'right-0 bg-negative')}
          style={{ width: `${width}%` }}
        />
      )}
    </span>
  )
  return (
    <span aria-hidden className={cn(BAR_BOX, 'relative inline-flex overflow-hidden rounded-full bg-muted')}>
      {fill('negative')}
      {fill('positive')}
      <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-foreground/40" />
    </span>
  )
}

const MARKER_STYLE = {
  override: 'bg-primary',
  manual: 'bg-(--chart-4)',
  snapshot: 'border border-muted-foreground bg-transparent',
} as const

/** A small dot before a number with a tooltip and the same words for screen readers. */
function Marker({ kind, title, children }: { kind: keyof typeof MARKER_STYLE; title: string; children: ReactNode }) {
  return (
    <span title={title} data-marker={kind} className="mr-1.5 inline-flex items-center align-middle">
      <span className={cn('size-1.5 rounded-full', MARKER_STYLE[kind])} aria-hidden />
      <span className="sr-only">{children}</span>
    </span>
  )
}

/** Headers that may wrap onto two lines when the table is squeezed, so the table fits a 1280px screen without scrolling. */
const WRAP = 'whitespace-normal leading-tight'

const Th = ({ children, title, left, className }: { children: ReactNode; title?: string; left?: boolean; className?: string }) => (
  <th scope="col" title={title} className={cn('whitespace-nowrap px-1.5 pb-1.5 pt-1 align-bottom text-sm font-medium text-muted-foreground', left ? 'text-left' : 'text-right', className)}>
    {children}
  </th>
)

const Td = ({ children, className }: { children?: ReactNode; className?: string }) => (
  <td className={cn('num whitespace-nowrap px-1.5 py-0 text-right align-middle', className)}>{children}</td>
)

function ActualCell({ row, save }: { row: PlanRow; save: (patch: Partial<Update>) => Promise<void> }) {
  const label = `${MONTH_LABELS[row.month - 1]} actual`
  if (row.portfolio_fact_source === 'snapshot' && row.portfolio_fact !== null) {
    return (
      <>
        {row.fact_date && (
          <Marker kind="snapshot" title={`Taken from the investment portfolio of the ${formatMonthDay(row.fact_date)} snapshot`}>
            as of {formatMonthDay(row.fact_date)}
          </Marker>
        )}
        <Plain>{money(row.portfolio_fact)}</Plain>
      </>
    )
  }
  return (
    <>
      {row.portfolio_fact_source === 'manual' && (
        <Marker kind="manual" title="Typed in by hand; clear it to use the snapshot value">
          manual
        </Marker>
      )}
      <EditableMoney
        value={row.portfolio_fact}
        label={label}
        emptyTitle="Type the actual value; it is saved as a manual value"
        onCommit={(next) => save({ portfolio_fact: next })}
      />
    </>
  )
}

/**
 * The monthly table, two groups side by side: Plan (what was planned) and Actual (what happened). Amounts are plain digits;
 * the group headers carry the currency. `onSave` gets only the edited field; the caller completes it to the month's three
 * inputs from the latest data (the API replaces a month as a whole). `year` and `today` (an ISO date, default today) decide
 * which month is highlighted and which Actual cells are muted as future. `plan` gives the rate the yields are coloured
 * against; `latestFactMonth` picks the month the Total row's Fact and Difference come from. With `onOpenInterest`, the month
 * name and the Interest received cell open that month's entries; without it they are plain.
 */
export function PlanTable({
  rows,
  totals,
  onSave,
  year,
  today = localToday(),
  plan,
  latestFactMonth = null,
  onOpenInterest,
}: {
  rows: PlanRow[]
  totals: { contributions: string; planInterest: string; interestFact: string }
  onSave: (month: number, patch: Partial<Update>) => Promise<unknown>
  year?: number
  today?: string
  plan?: Pick<PlanParams, 'annual_rate' | 'tax_factor'>
  latestFactMonth?: number | null
  onOpenInterest?: (month: number) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [last, setLast] = useState<LastChange | null>(null)
  const [undoing, setUndoing] = useState(false)

  function saver(row: PlanRow) {
    return async (patch: Partial<Update>) => {
      setLast(null) // only the latest change can be undone
      try {
        const result = await onSave(row.month, patch)
        const previous = previousOf(result) ?? monthInputs(row)
        const description = describeChange(row, previous, patch)
        setError(null)
        if (description) setLast({ year, month: row.month, previous, description })
      } catch (e) {
        setError(`Could not save ${MONTH_LABELS[row.month - 1]}: ${e instanceof Error ? e.message : 'unknown error'}`)
        throw e
      }
    }
  }

  async function undo() {
    if (!last || undoing) return
    setUndoing(true)
    try {
      await onSave(last.month, last.previous)
      setError(null)
      setLast(null)
    } catch (e) {
      setError(`Could not undo: ${e instanceof Error ? e.message : 'unknown error'}`)
    } finally {
      setUndoing(false)
    }
  }

  const rate = plan ? effectiveRate(plan) : null
  const diffs = rows.flatMap((r) => (r.portfolio_diff === null ? [] : [decimalAbs(r.portfolio_diff)]))
  const maxDiff = diffs.reduce<string>((max, d) => (compareDecimal(d, max) > 0 ? d : max), '0')
  const december = rows.find((r) => r.month === 12) ?? rows[rows.length - 1]
  const latest = latestFactMonth === null ? undefined : rows.find((r) => r.month === latestFactMonth)
  const interestDiffs = rows.flatMap((r) => (r.interest_diff === null ? [] : [r.interest_diff]))
  const hasInterestFact = rows.some((r) => r.interest_fact !== null)
  const interestDiffTotal = interestDiffs.length ? decimalSum(interestDiffs) : null

  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="rounded-(--radius) border border-negative p-3 text-sm text-negative">
          {error}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] border-collapse text-sm">
          <thead>
            <tr>
              <th scope="col" colSpan={5} className="border-b-2 px-1.5 pb-1 text-left text-base font-semibold" style={{ borderBottomColor: 'var(--chart-1)' }}>
                Plan<span aria-hidden>, ₽</span>
                <span className="sr-only"> group, in rubles</span>
              </th>
              <th scope="col" colSpan={5} className={cn('border-b-2 px-1.5 pb-1 text-left text-base font-semibold', DIVIDER)} style={{ borderBottomColor: 'var(--chart-3)' }}>
                Actual<span aria-hidden>, ₽</span>
                <span className="sr-only"> group, in rubles</span>
              </th>
            </tr>
            <tr className="border-b border-border">
              <Th left>Month</Th>
              <Th title="Planned value at the start of the month">Plan start</Th>
              <Th title="Planned contribution for the month. Click to override; clear the value to go back to the default.">Contribution</Th>
              <Th title="Planned interest for the month">Interest</Th>
              <Th>Plan end</Th>
              <Th title="Investment portfolio value at the month's last check-in, or the value typed in" className={DIVIDER}>
                Fact
              </Th>
              <Th title="Fact minus plan end">vs plan</Th>
              <Th title="Interest, coupons and dividends received this month: the sum of its entries" className={WRAP}>Interest received</Th>
              <Th title="Interest received minus planned interest"><span className="sr-only">Interest</span> vs plan</Th>
              <Th title="Interest received ÷ previous month's fact × 12; green when at or above the plan rate after tax" className={WRAP}>Annual yield</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => {
              const save = saver(row)
              const name = MONTH_LABELS[row.month - 1]
              const phase = year === undefined ? 'past' : monthPhase(year, row.month, today)
              const actualSide = phase === 'future' ? 'text-muted-foreground' : undefined
              return (
                <tr key={row.month} data-month={row.month} data-phase={phase} aria-current={phase === 'current' ? 'date' : undefined} className={cn('group/row', phase === 'current' && 'bg-primary/10')}>
                  <th scope="row" className={cn('px-1.5 py-0 text-left align-middle font-medium', phase === 'current' && 'shadow-[inset_3px_0_0_var(--primary)]')}>
                    {onOpenInterest ? (
                      <button
                        type="button"
                        onClick={() => onOpenInterest(row.month)}
                        aria-label={`${name}, open interest entries`}
                        title={`Open the interest entries of ${name}`}
                        className="-mx-1.5 rounded-(--radius) px-1.5 py-0.5 font-medium hover:bg-muted"
                      >
                        {name}
                      </button>
                    ) : (
                      name
                    )}
                  </th>
                  <Td>
                    <Plain>{money(row.plan_start)}</Plain>
                  </Td>
                  <Td className={row.contribution_overridden ? 'text-primary' : undefined}>
                    {row.contribution_overridden && (
                      <Marker kind="override" title="Overrides the plan's monthly contribution. Clear the value to use the default.">
                        override
                      </Marker>
                    )}
                    <EditableMoney
                      value={row.contribution}
                      label={`${name} contribution`}
                      className={row.contribution_overridden ? 'font-medium' : undefined}
                      onCommit={async (next) => {
                        if (next === null && !row.contribution_overridden) return
                        await save({ contribution: next })
                      }}
                    />
                  </Td>
                  <Td>
                    <Plain>{money(row.plan_interest)}</Plain>
                  </Td>
                  <Td className="font-medium">
                    <Plain>{money(row.plan_end)}</Plain>
                  </Td>
                  <Td className={cn(DIVIDER, actualSide)}>
                    <ActualCell row={row} save={save} />
                  </Td>
                  <Td className={actualSide}>
                    <span className="inline-flex items-center justify-end gap-2 align-middle">
                      <Diff diff={row.portfolio_diff} base={row.plan_end} />
                      {row.portfolio_diff !== null && <DiffBar diff={row.portfolio_diff} max={maxDiff} />}
                    </span>
                  </Td>
                  <Td className={actualSide}>
                    {/* The sum of the month's interest entries; the entries open from here. */}
                    {onOpenInterest ? (
                      <button
                        type="button"
                        onClick={() => onOpenInterest(row.month)}
                        aria-label={`${name} interest received, ${row.interest_fact === null ? 'no entries' : formatMoney(row.interest_fact, 'RUB', { digits: 0 })}, open entries`}
                        title={row.interest_fact === null ? 'No entries yet. Click to add one.' : 'Open the entries'}
                        className={CELL_BUTTON}
                      >
                        {row.interest_fact === null ? (
                          <span aria-hidden data-add-placeholder className="text-xs text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-visible/add:opacity-100">
                            + add
                          </span>
                        ) : (
                          money(row.interest_fact)
                        )}
                      </button>
                    ) : row.interest_fact === null ? (
                      <Blank />
                    ) : (
                      <Plain>{money(row.interest_fact)}</Plain>
                    )}
                  </Td>
                  <Td className={actualSide}>
                    <Diff diff={row.interest_diff} />
                  </Td>
                  <Td className={actualSide}>
                    {row.annualized_yield === null ? (
                      <Blank />
                    ) : (
                      <Plain
                        className={rate === null ? undefined : yieldTone(row.annualized_yield, rate)}
                        title={rate === null ? undefined : `Plan rate ${yieldText(rate)}`}
                      >
                        {yieldText(row.annualized_yield)}
                      </Plain>
                    )}
                  </Td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-border font-medium">
              <th scope="row" className="px-1.5 py-0 text-left">
                Total
              </th>
              <Td>
                <Blank />
              </Td>
              <Td>
                <Plain>{money(totals.contributions)}</Plain>
              </Td>
              <Td>
                <Plain>{money(totals.planInterest)}</Plain>
              </Td>
              <Td>{december ? <Plain>{money(december.plan_end)}</Plain> : <Blank />}</Td>
              <Td className={DIVIDER}>{latest && latest.portfolio_fact !== null ?<Plain>{money(latest.portfolio_fact)}</Plain> : <Blank />}</Td>
              <Td>
                <span className="inline-flex items-center justify-end gap-2 align-middle">
                  <Diff diff={latest?.portfolio_diff ?? null} base={latest?.plan_end} />
                  {latest && latest.portfolio_diff !== null && <span aria-hidden className={cn(BAR_BOX, 'invisible')} />}
                </span>
              </Td>
              <Td>{hasInterestFact ? <Plain>{money(totals.interestFact)}</Plain> : <Blank />}</Td>
              <Td>
                <Diff diff={interestDiffTotal} />
              </Td>
              <Td>
                <Blank />
              </Td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p role="status" className="text-sm empty:hidden">
        {last && last.year === year && (
          <>
            {last.description}
            <span aria-hidden> &middot; </span>
            <button type="button" onClick={() => void undo()} disabled={undoing} className="font-medium text-primary underline underline-offset-2 hover:no-underline disabled:opacity-50">
              Undo
            </button>
          </>
        )}
      </p>
    </div>
  )
}
