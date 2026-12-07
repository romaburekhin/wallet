import { useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowUpDown } from 'lucide-react'
import type { components } from '@/api/schema'
import { BreakdownSections } from '@/components/BreakdownBars'
import { StepLinks } from './StepLinks'
import { IssueMessage } from '@/components/IssueMessage'
import { NetWorthTrendChart } from '@/components/charts/NetWorthTrendChart'
import { changeRows, classChangeRows, investChangeRows, trendPoints, type ChangeRow, type ClassChangeRow, type TrendRange } from '@/lib/changes'
import { SortHeader } from '@/components/SortHeader'
import { nextSort, sortRows, type SortState, type SortValue } from '@/lib/sorting'
import { Button } from '@/components/ui/button'
import { Card, CardTitle } from '@/components/ui/card'
import { assetClassColor, ASSET_CLASS_LABEL, ASSET_CLASS_ORDER, type AssetClass } from '@/lib/labels'
import { classBreakdown, currencyBreakdown } from '@/lib/breakdowns'
import { decimalAbs, decimalSub, formatMoney, formatPercent, isFlat, isNegative, isZero, percentOf } from '@/lib/money'
import { LARGE_CHANGE_ROW, cn, deltaClass } from '@/lib/utils'

type Detail = components['schemas']['SnapshotDetail']
type Summary = components['schemas']['SnapshotSummary']
type Position = components['schemas']['PositionRead']

const TOP = 10
const RANGES: [TrendRange, string][] = [
  ['weeks12', '12 weeks'],
  ['months6', '6 months'],
  ['months12', '12 months'],
  ['all', 'All'],
]

type ColKey = 'name' | 'last' | 'now' | 'delta' | 'percent'

const classValue = (r: ClassChangeRow, key: ColKey): SortValue =>
  key === 'name' ? { text: r.assetClass === null ? '' : ASSET_CLASS_LABEL[r.assetClass] } : { decimal: r[key] }
const changeValue = (r: ChangeRow, key: ColKey): SortValue => (key === 'name' ? { text: r.name } : { decimal: r[key] })

/** The Review tables open sorted by Change: the biggest rise first, the biggest fall last. */
const BY_CHANGE: SortState<ColKey> = { key: 'delta', dir: 'desc' }

/** Per asset class, last week vs this week; the final row (assetClass null) is the total and stays last under any sort. */
function ClassTable({ title, rows, totalLabel }: { title: string; rows: ClassChangeRow[]; totalLabel: string }) {
  const [sort, setSort] = useState<SortState<ColKey>>(BY_CHANGE)
  const onSort = (key: ColKey) => setSort((s) => nextSort(s, key, key !== 'name'))
  const shown = useMemo(() => {
    const body = rows.filter((r) => r.assetClass !== null)
    return [...sortRows(body, (r) => classValue(r, sort.key), sort.dir), ...rows.filter((r) => r.assetClass === null)]
  }, [rows, sort])
  return (
    <Card className="flex flex-col gap-4">
      <CardTitle>{title}</CardTitle>
      <table className="w-full table-fixed border-separate border-spacing-0 text-sm" aria-label={title}>
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <SortHeader label="Class" sortKey="name" state={sort} onSort={onSort} align="left" className="pr-3" />
            <SortHeader label="Last week" sortKey="last" state={sort} onSort={onSort} className="w-32 pr-3" />
            <SortHeader label="This week" sortKey="now" state={sort} onSort={onSort} className="w-32 pr-3" />
            <SortHeader label="Change" sortKey="delta" state={sort} onSort={onSort} className="w-32 pr-3" />
            <SortHeader label="Change %" sortKey="percent" state={sort} onSort={onSort} className="w-24" />
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => {
            const total = r.assetClass === null
            return (
              <tr key={r.assetClass ?? 'total'} className={cn(total && 'font-semibold')}>
                <th scope="row" className={cn('py-2 pr-3 text-left', total ? 'border-t-2 border-border font-semibold' : 'border-t border-border font-medium')}>
                  {total ? (
                    totalLabel
                  ) : (
                    <span className="inline-flex items-center gap-2">
                      <span className="size-3 shrink-0 rounded-sm" style={{ background: assetClassColor(r.assetClass!) }} aria-hidden />
                      {ASSET_CLASS_LABEL[r.assetClass!]}
                    </span>
                  )}
                </th>
                <td className={cn('num py-2 pr-3 text-right', total ? 'border-t-2 border-border' : 'border-t border-border text-muted-foreground')}>{formatMoney(r.last, 'RUB', { digits: 0 })}</td>
                <td className={cn('num py-2 pr-3 text-right', total ? 'border-t-2 border-border' : 'border-t border-border')}>{formatMoney(r.now, 'RUB', { digits: 0 })}</td>
                <td className={cn('num py-2 pr-3 text-right font-medium', total ? 'border-t-2 border-border' : 'border-t border-border', deltaClass(r.delta))}>
                  {formatMoney(r.delta, 'RUB', { digits: 0, signed: true })}
                </td>
                <td className={cn('num py-2 text-right text-muted-foreground', total ? 'border-t-2 border-border' : 'border-t border-border')}>{r.percent === null ? '—' : formatPercent(r.percent, true)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </Card>
  )
}

function ClassChanges({ draft, previous }: { draft: Detail; previous: Detail }) {
  const rows = useMemo(() => classChangeRows(draft, previous), [draft, previous])
  return <ClassTable title="Changes by asset class" rows={rows} totalLabel="Net worth" />
}

function InvestChanges({ draft, previous }: { draft: Detail; previous: Detail }) {
  const rows = useMemo(() => investChangeRows(draft, previous), [draft, previous])
  // A legacy per-class week has no position rows: its flags are missing, so the whole portfolio would read as this week's gain.
  if (rows.length === 0 || !previous.items.some((i) => i.position_id !== null)) return null
  return <ClassTable title="Invest portfolio" rows={rows} totalLabel="Invest portfolio" />
}

const INVEST = 'invest'
/** The filter row: All (null), the investment portfolio, or one asset class. */
type Filter = AssetClass | typeof INVEST | null

function BiggestChanges({ draft, previous, positions }: { draft: Detail; previous: Detail | undefined; positions: Position[] | undefined }) {
  const [all, setAll] = useState(false)
  const [filter, setFilter] = useState<Filter>(null)
  const [sort, setSort] = useState<SortState<ColKey>>(BY_CHANGE)
  const institutionOf = useMemo(() => new Map((positions ?? []).map((p) => [p.id, p.institution])), [positions])
  const rows = useMemo(() => changeRows(draft.items, previous?.items ?? [], draft.issues), [draft.items, draft.issues, previous])
  const comparable = previous !== undefined && previous.items.some((i) => i.position_id !== null)
  const classes = ASSET_CLASS_ORDER.filter((c) => rows.some((r) => r.assetClass === c))
  // A class that is no longer in the rows (the draft changed underneath) falls back to All.
  const hasInvest = rows.some((r) => r.inInvest)
  const active: Filter = filter === INVEST ? (hasInvest ? INVEST : null) : filter !== null && classes.includes(filter) ? filter : null
  // Invest portfolio: the position is flagged on this week's row or on last week's.
  const filtered = active === null ? rows : active === INVEST ? rows.filter((r) => r.inInvest) : rows.filter((r) => r.assetClass === active)
  const sorted = useMemo(() => sortRows(filtered, (r) => changeValue(r, sort.key), sort.dir), [filtered, sort])
  const shown = all ? sorted : sorted.slice(0, TOP)
  const onSort = (key: ColKey) => setSort((s) => nextSort(s, key, key !== 'name'))
  const choose = (c: Filter) => {
    setFilter(c)
    setAll(false)
  }
  return (
    <Card className="flex flex-col gap-4">
      <CardTitle>Biggest changes vs last week</CardTitle>
      {!comparable ? (
        <p className="text-sm text-muted-foreground">There is no per-position data for last week to compare with.</p>
      ) : (
        <>
          <div role="group" aria-label="Biggest changes filter" className="flex flex-wrap gap-2">
            {([null, ...(hasInvest ? [INVEST] : []), ...classes] as Filter[]).map((c) => (
              <button
                key={c ?? 'all'}
                type="button"
                aria-pressed={active === c}
                onClick={() => choose(c)}
                className={cn(
                  'inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium transition-colors',
                  active === c ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground',
                )}
              >
                {c !== null && c !== INVEST && <span className="size-2.5 shrink-0 rounded-full" style={{ background: assetClassColor(c) }} aria-hidden />}
                {c === null ? 'All' : c === INVEST ? 'Invest portfolio' : ASSET_CLASS_LABEL[c]}
              </button>
            ))}
          </div>
          <table className="w-full table-fixed border-separate border-spacing-0 text-sm" aria-label="Biggest changes vs last week">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <SortHeader label="Position" sortKey="name" state={sort} onSort={onSort} align="left" className="pr-3" />
                <SortHeader label="Last week" sortKey="last" state={sort} onSort={onSort} className="w-32 pr-3" />
                <SortHeader label="This week" sortKey="now" state={sort} onSort={onSort} className="w-32 pr-3" />
                <SortHeader label="Change" sortKey="delta" state={sort} onSort={onSort} className="w-32 pr-3" />
                <SortHeader label="Change %" sortKey="percent" state={sort} onSort={onSort} className="w-24" />
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.positionId} className={cn(r.largeChange && LARGE_CHANGE_ROW)}>
                  <th scope="row" className="border-t border-border py-2 pr-3 text-left font-medium break-words">
                    <span className="inline-flex flex-wrap items-baseline gap-x-2">
                      {r.name}
                      <span data-testid="position-detail" className="text-xs font-normal text-muted-foreground">
                        {[institutionOf.get(r.positionId), r.ccy].filter(Boolean).join(' · ')}
                      </span>
                      {r.isNew && <span className="rounded-sm bg-muted px-1.5 text-xs font-normal text-muted-foreground">new</span>}
                      {r.largeChange && (
                        <span className="mt-0.5 shrink-0 text-muted-foreground" data-testid="large-change">
                          <ArrowUpDown className="size-4" aria-hidden />
                          <span className="sr-only">Large change</span>
                        </span>
                      )}
                    </span>
                  </th>
                  <td className="num border-t border-border py-2 pr-3 text-right text-muted-foreground">{formatMoney(r.last, 'RUB', { digits: 0 })}</td>
                  <td className="num border-t border-border py-2 pr-3 text-right">{formatMoney(r.now, 'RUB', { digits: 0 })}</td>
                  <td className={cn('num border-t border-border py-2 pr-3 text-right font-medium', deltaClass(r.delta))}>
                    {formatMoney(r.delta, 'RUB', { digits: 0, signed: true })}
                  </td>
                  <td className="num border-t border-border py-2 text-right text-muted-foreground">{r.percent === null ? '—' : formatPercent(r.percent, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length > TOP && (
            <div>
              <Button variant="outline" size="sm" onClick={() => setAll((v) => !v)} aria-pressed={all}>
                {all ? `Show top ${TOP}` : `Show all ${filtered.length}`}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  )
}

function Trend({ draft, history }: { draft: Detail; history: Summary[] | undefined }) {
  const [range, setRange] = useState<TrendRange>('weeks12')
  const points = useMemo(
    () => (history ? trendPoints(history, { date: draft.date, netWorth: draft.totals.net_worth_base }, range) : []),
    [history, draft.date, draft.totals.net_worth_base, range],
  )
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>Net worth, recent weeks</CardTitle>
        <div role="group" aria-label="Chart range" className="flex rounded-(--radius) bg-muted p-0.5 text-sm">
          {RANGES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={range === id}
              onClick={() => setRange(id)}
              className={cn('rounded-[calc(var(--radius)-2px)] px-3 py-1 font-medium transition-colors', range === id ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {history && <NetWorthTrendChart points={points} />}
      <p className="text-sm text-muted-foreground">The dashed point is this draft; it becomes final when you finalize.</p>
    </Card>
  )
}

function Delta({ now, before }: { now: string; before: string | undefined }) {
  if (before === undefined) return <span className="text-sm text-muted-foreground">No previous snapshot</span>
  const delta = decimalSub(now, before)
  if (isFlat(delta)) return <span className="text-sm text-muted-foreground">No change</span>
  const pct = isZero(before) ? undefined : percentOf(delta, decimalAbs(before))
  return (
    <span className={cn('num text-sm', isNegative(delta) ? 'text-negative' : 'text-positive')}>
      {formatMoney(delta, 'RUB', { digits: 0, signed: true })}
      {pct && <span className="ml-1">({formatPercent(pct, true)})</span>}
    </span>
  )
}

export function ReviewStep({
  draft,
  previous,
  history,
  positions,
  blocker,
  fixSteps = [],
  onGoStep,
  finalizing,
  error,
  onBack,
  onFinalize,
  interest,
}: {
  /** The interest received card (it loads its own data), placed after Biggest changes. */
  interest?: ReactNode
  draft: Detail
  previous: Detail | undefined
  /** The snapshot list (drafts included) for the trend chart; undefined while it loads. */
  history: Summary[] | undefined
  /** The positions the check-in already loaded; gives each changed row its bank. Undefined while loading. */
  positions?: Position[]
  /** Why finalizing is not possible right now (unsaved edits), if so. */
  blocker: string | null
  /** The steps with edits to fix, named after the blocker text as links. */
  fixSteps?: { id: string; label: string }[]
  onGoStep?: (id: string) => void
  finalizing: boolean
  error: string | null
  onBack: () => void
  onFinalize: () => void
}) {
  const totals: [string, string, string | undefined][] = [
    ['Net worth', draft.totals.net_worth_base, previous?.totals.net_worth_base],
    ['Assets', draft.totals.assets_base, previous?.totals.assets_base],
    ['Liabilities', draft.totals.liabilities_base, previous?.totals.liabilities_base],
  ]
  // A large change is highlighted in the tables, not listed: it is usually the owner's own deposit or withdrawal.
  const issues = draft.issues.filter((i) => i.code !== 'large_change')
  return (
    <div className="flex flex-col gap-(--gap)">
      <Card className="flex flex-col gap-5">
        <h2 tabIndex={-1} data-step-heading className="text-2xl focus:outline-none">
          Review
        </h2>
        <dl className="grid gap-6 sm:grid-cols-3">
          {totals.map(([label, now, before], i) => (
            <div key={label} className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className={cn('num font-semibold tracking-tight', i === 0 ? 'text-4xl' : 'text-2xl', isNegative(now) && 'text-negative')}>
                {formatMoney(now, 'RUB', { digits: 0 })}
              </dd>
              <dd>
                <Delta now={now} before={before} />
              </dd>
            </div>
          ))}
        </dl>
      </Card>

      <Trend draft={draft} history={history} />

      {previous !== undefined && <ClassChanges draft={draft} previous={previous} />}
      {previous !== undefined && <InvestChanges draft={draft} previous={previous} />}
      <BiggestChanges draft={draft} previous={previous} positions={positions} />
      {interest}

      <div className="grid gap-(--gap) xl:grid-cols-2">
        <Card className="flex flex-col gap-4">
          <CardTitle>By asset class</CardTitle>
          <BreakdownSections {...classBreakdown(draft)} />
        </Card>
        <Card className="flex flex-col gap-4">
          <CardTitle>By currency</CardTitle>
          <BreakdownSections {...currencyBreakdown(draft)} />
        </Card>
      </div>

      <Card className="flex flex-col gap-3">
        <CardTitle>Issues to look at</CardTitle>
        {issues.length === 0 ? (
          <p>Nothing looks off.</p>
        ) : (
          <>
            <ul className="flex flex-col gap-2">
              {issues.map((i) => (
                <li key={`${i.code}-${i.position_id}-${i.message}`} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-negative" aria-hidden />
                  <span>
                    <IssueMessage text={i.message} />
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">Issues never block finalizing. They are hints to double-check a number.</p>
          </>
        )}
      </Card>

      {error && (
        <p role="alert" className="text-negative">
          Could not finalize. {error}
        </p>
      )}
      {blocker && (
        <p className="text-sm text-muted-foreground">
          {blocker}
          {fixSteps.length > 0 && (
            <>
              {' Go back to '}
              <StepLinks steps={fixSteps} onGo={(id) => onGoStep?.(id)} />
              {' to fix them.'}
            </>
          )}
        </p>
      )}
      <div className="flex justify-between gap-3">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onFinalize} disabled={finalizing || blocker !== null}>
          {finalizing ? 'Finalizing…' : 'Finalize'}
        </Button>
      </div>
    </div>
  )
}
