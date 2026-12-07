import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useInterestSummary, usePlanVsActual } from '@/api/hooks'
import { PlanLegend } from '@/components/charts/PlanChart'
import { Card, CardTitle } from '@/components/ui/card'
import { ACTUAL_COLOR } from '@/lib/chartColors'
import { interestTrendPoints, type InterestTrendPoint } from '@/lib/interestTrend'
import { formatCompact, formatMoney, toPlotNumber } from '@/lib/money'

const AXIS = { fill: 'var(--muted-foreground)', fontSize: 12 }
const PLAN_COLOR = 'var(--chart-1)'
const money = (v: string) => formatMoney(v, 'RUB', { digits: 0 })

function TrendTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: InterestTrendPoint }[] }) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null
  return (
    <div className="rounded-(--radius) border border-border bg-card px-3 py-2 text-sm text-card-foreground shadow-lg">
      <div className="mb-1 font-medium">
        {point.label}
        {point.partial && <span className="font-normal text-muted-foreground"> (so far)</span>}
      </div>
      <div className="num flex items-center justify-between gap-6">
        <span className="text-muted-foreground">Actual</span>
        <span>{point.actual === null ? '—' : money(point.actual)}</span>
      </div>
      {point.plan !== null && (
        <div className="num flex items-center justify-between gap-6">
          <span className="text-muted-foreground">Plan</span>
          <span>{money(point.plan)}</span>
        </div>
      )}
    </div>
  )
}

/**
 * Review: interest received month by month in the check-in year, up to the check-in month (month to date), with the
 * plan's interest when the year has a plan. Hidden while the year has no interest received.
 */
export function InterestTrendCard({ date }: { date: string }) {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const summary = useInterestSummary(year)
  const plan = usePlanVsActual(year) // 404 without a plan: no plan line
  if (!summary.data || summary.data.rows.length === 0) return null
  const points = interestTrendPoints(
    summary.data.month_totals,
    plan.data?.months.map((m) => m.plan_interest),
    month,
  )
  const data = points.map((p) => ({ ...p, actualValue: p.actual === null ? null : toPlotNumber(p.actual), planValue: p.plan === null ? null : toPlotNumber(p.plan) }))
  const hasPlan = points.some((p) => p.plan !== null)
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>Interest received</CardTitle>
        {hasPlan && <PlanLegend view="lines" />}
      </div>
      <div style={{ height: 240 }} role="img" aria-label={`Interest received by month in ${year}, ${points.at(-1)!.label} so far`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={64} tickFormatter={(v: number) => formatCompact(v)} />
            <Tooltip content={<TrendTooltip />} />
            {hasPlan && <Line type="monotone" dataKey="planValue" name="Plan" stroke={PLAN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />}
            <Line type="monotone" dataKey="actualValue" name="Actual" stroke={ACTUAL_COLOR} strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}
