import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { TrendPoint } from '@/lib/changes'
import { formatCompact, formatDate, formatTooltipMoney } from '@/lib/money'

const AXIS = { fill: 'var(--muted-foreground)', fontSize: 12 }

interface TipItem {
  name?: string | number
  value?: number | string
  color?: string
}

function TrendTooltip({ active, payload, label }: { active?: boolean; payload?: readonly TipItem[]; label?: string | number }) {
  if (!active || !payload?.length) return null
  // The last final point repeats in the dashed series so the dash connects: show each date once.
  const items = payload.filter((p) => p.value !== undefined && p.value !== null)
  const draft = items.find((p) => p.name === 'This week (draft)')
  const shown = items.length > 1 && draft && items.some((p) => p.name === 'Final') ? items.filter((p) => p.name === 'Final') : items
  return (
    <div className="rounded-(--radius) border border-border bg-card px-3 py-2 text-sm text-card-foreground shadow-lg">
      <div className="mb-1 font-medium">{formatDate(String(label))}</div>
      {shown.map((p) => (
        <div key={String(p.name)} className="num flex items-center justify-between gap-6">
          <span className="text-muted-foreground">{p.name}</span>
          <span>{formatTooltipMoney(Number(p.value))}</span>
        </div>
      ))}
    </div>
  )
}

/** Net worth over the recent weeks: finals as a solid line, this week's draft as a dashed segment ending in a hollow marker. */
export function NetWorthTrendChart({ points, height = 260 }: { points: TrendPoint[]; height?: number }) {
  const last = points.length - 1
  return (
    <div style={{ height }} role="img" aria-label="Net worth over recent weeks, this draft as the last point">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="date" tick={AXIS} tickLine={false} axisLine={false} minTickGap={64} tickFormatter={(d: string) => formatDate(d, 'short')} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={64} domain={['auto', 'auto']} tickFormatter={(v: number) => formatCompact(v)} />
          <Tooltip content={<TrendTooltip />} />
          <Line type="monotone" dataKey="value" name="Final" stroke="var(--foreground)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
          <Line
            type="linear"
            dataKey="draft"
            name="This week (draft)"
            stroke="var(--foreground)"
            strokeWidth={2}
            strokeDasharray="6 4"
            dot={(p: { cx?: number; cy?: number; index?: number }) =>
              p.index === last && p.cx !== undefined && p.cy !== undefined ? (
                <circle key={`dot-${p.index}`} cx={p.cx} cy={p.cy} r={6} fill="var(--card)" stroke="var(--foreground)" strokeWidth={2.5} />
              ) : (
                <g key={`dot-${p.index}`} />
              )
            }
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
