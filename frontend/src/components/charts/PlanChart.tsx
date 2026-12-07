import { useId, useState, type KeyboardEvent } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Card, CardTitle } from '@/components/ui/card'
import { ACTUAL_COLOR } from '@/lib/chartColors'
import { formatCompact, formatMoney, toPlotNumber } from '@/lib/money'
import { MONTH_LABELS, diffPercentText, metricOf, type PlanMetric, type PlanRow } from '@/lib/plan'
import { cn } from '@/lib/utils'

const AXIS = { fill: 'var(--muted-foreground)', fontSize: 12 }
const money = (v: string, signed = false) => formatMoney(v, 'RUB', { digits: 0, signed })

export type PlanView = 'bars' | 'lines'

const METRIC_LABEL: Record<PlanMetric, string> = { portfolio: 'Portfolio', interest: 'Interest' }
const METRICS = Object.keys(METRIC_LABEL) as PlanMetric[]
const VIEW_LABEL: Record<PlanView, string> = { bars: 'Bars', lines: 'Lines' }
const PLAN_COLOR = 'var(--chart-1)'

interface Point {
  label: string
  plan: number
  actual: number | null
  /** Exact amounts for the tooltip. */
  planText: string
  actualText: string | null
  diff: string | null
  base: string
}

function planChartData(rows: PlanRow[], metric: PlanMetric): Point[] {
  return rows.map((row) => {
    const m = metricOf(row, metric)
    return {
      label: MONTH_LABELS[row.month - 1],
      plan: toPlotNumber(m.plan),
      actual: m.actual === null ? null : toPlotNumber(m.actual),
      planText: m.plan,
      actualText: m.actual,
      diff: m.diff,
      base: m.plan,
    }
  })
}

function PlanTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: Point }[] }) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null
  const pct = point.diff === null ? null : diffPercentText(point.diff, point.base)
  return (
    <div className="rounded-(--radius) border border-border bg-card px-3 py-2 text-sm text-card-foreground shadow-lg">
      <div className="mb-1 font-medium">{point.label}</div>
      <div className="num flex items-center justify-between gap-6">
        <span className="flex items-center gap-2 text-muted-foreground">
          <span className="size-2 rounded-full" style={{ background: PLAN_COLOR }} />
          Plan
        </span>
        <span>{money(point.planText)}</span>
      </div>
      {point.actualText !== null && point.diff !== null && (
        <>
          <div className="num flex items-center justify-between gap-6">
            <span className="flex items-center gap-2 text-muted-foreground">
              <span className="size-2 rounded-full" style={{ background: ACTUAL_COLOR }} />
              Actual
            </span>
            <span>{money(point.actualText)}</span>
          </div>
          <div className="num flex items-center justify-between gap-6">
            <span className="text-muted-foreground">Difference</span>
            <span>
              {money(point.diff, true)}
              {pct && ` (${pct})`}
            </span>
          </div>
        </>
      )}
    </div>
  )
}

/** The two series with their colours: a swatch that matches the drawing (a bar or a line). */
export function PlanLegend({ view = 'lines' }: { view?: PlanView }) {
  return (
    <ul className="flex items-center gap-4 text-sm text-muted-foreground" aria-label="Chart legend">
      <li className="flex items-center gap-2">
        {view === 'bars' ? <span className="size-2.5 rounded-sm" style={{ background: PLAN_COLOR }} aria-hidden /> : <span className="h-0.5 w-4 rounded-full" style={{ background: PLAN_COLOR }} aria-hidden />}
        Plan
      </li>
      <li className="flex items-center gap-2">
        {view === 'bars' ? (
          <span className="size-2.5 rounded-sm" style={{ background: ACTUAL_COLOR }} aria-hidden />
        ) : (
          <span className="size-2.5 rounded-full border-2" style={{ borderColor: ACTUAL_COLOR }} aria-hidden />
        )}
        Actual
      </li>
    </ul>
  )
}

/**
 * One metric by month. Bars: plan and actual side by side per month (a month without a fact has no actual bar).
 * Lines: the planned path as a line, the actual as a line with dots for the months that have one.
 */
export function PlanChart({ rows, metric = 'portfolio', view = 'bars', height = 300 }: { rows: PlanRow[]; metric?: PlanMetric; view?: PlanView; height?: number }) {
  const data = planChartData(rows, metric)
  const margin = { top: 8, right: 12, bottom: 0, left: 0 }
  const common = (
    <>
      <CartesianGrid vertical={false} stroke="var(--border)" />
      <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} />
      <YAxis tick={AXIS} tickLine={false} axisLine={false} width={64} domain={view === 'bars' ? [(min: number) => Math.min(0, min), 'auto'] : ['auto', 'auto']} tickFormatter={(v: number) => formatCompact(v)} />
    </>
  )
  return (
    <div style={{ height }} role="img" data-metric={metric} data-view={view} aria-label={`Planned and actual ${metric === 'portfolio' ? 'portfolio value' : 'interest'} by month, ${view}`}>
      <ResponsiveContainer width="100%" height="100%">
        {view === 'bars' ? (
          <BarChart data={data} margin={margin} barCategoryGap="22%" barGap={3}>
            {common}
            <ReferenceLine y={0} stroke="var(--border)" />
            <Tooltip content={<PlanTooltip />} cursor={{ fill: 'var(--muted)', fillOpacity: 0.6 }} />
            <Bar dataKey="plan" name="Plan" fill={PLAN_COLOR} radius={[3, 3, 0, 0]} maxBarSize={26} isAnimationActive={false} />
            <Bar dataKey="actual" name="Actual" fill={ACTUAL_COLOR} radius={[3, 3, 0, 0]} maxBarSize={26} isAnimationActive={false} />
          </BarChart>
        ) : (
          <LineChart data={data} margin={margin}>
            {common}
            <Tooltip content={<PlanTooltip />} />
            <Line type="monotone" dataKey="plan" name="Plan" stroke={PLAN_COLOR} strokeWidth={2.5} dot={false} isAnimationActive={false} />
            <Line
              type="linear"
              dataKey="actual"
              name="Actual"
              stroke={ACTUAL_COLOR}
              strokeWidth={2.5}
              dot={{ r: 4, fill: 'var(--card)', stroke: ACTUAL_COLOR, strokeWidth: 2.5 }}
              activeDot={{ r: 5 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </LineChart>
        )}
      </ResponsiveContainer>
    </div>
  )
}

function Segmented({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex rounded-(--radius) bg-muted p-0.5 text-sm', className)} {...rest}>
      {children}
    </div>
  )
}

const segmentClass = (on: boolean) =>
  cn('min-w-20 rounded-[calc(var(--radius)-2px)] px-3 py-1 font-medium transition-colors', on ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')

/** The chart card of the plan page: Portfolio | Interest tabs, a Bars | Lines toggle, the legend and the chart. Opens on Portfolio, bars. */
export function PlanChartCard({ rows }: { rows: PlanRow[] }) {
  const [metric, setMetric] = useState<PlanMetric>('portfolio')
  const [view, setView] = useState<PlanView>('bars')
  const id = useId()

  function onTabKey(e: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const step = e.key === 'ArrowRight' ? 1 : -1
    const next = e.key === 'Home' ? METRICS[0] : e.key === 'End' ? METRICS[METRICS.length - 1] : METRICS[(METRICS.indexOf(metric) + step + METRICS.length) % METRICS.length]
    setMetric(next)
    document.getElementById(`${id}-${next}`)?.focus()
  }

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>Plan and actual portfolio</CardTitle>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented role="tablist" aria-label="Chart metric" onKeyDown={onTabKey}>
            {METRICS.map((m) => (
              <button
                key={m}
                id={`${id}-${m}`}
                type="button"
                role="tab"
                aria-selected={metric === m}
                aria-controls={`${id}-panel`}
                tabIndex={metric === m ? 0 : -1}
                onClick={() => setMetric(m)}
                className={segmentClass(metric === m)}
              >
                {METRIC_LABEL[m]}
              </button>
            ))}
          </Segmented>
          <Segmented role="group" aria-label="Chart type">
            {(Object.keys(VIEW_LABEL) as PlanView[]).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={segmentClass(view === v)}>
                {VIEW_LABEL[v]}
              </button>
            ))}
          </Segmented>
        </div>
      </div>
      <PlanLegend view={view} />
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${metric}`}>
        <PlanChart rows={rows} metric={metric} view={view} />
      </div>
    </Card>
  )
}
