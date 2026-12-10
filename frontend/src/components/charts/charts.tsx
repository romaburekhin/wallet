import { Area, AreaChart, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatCompact, formatDate, formatPercent, formatTooltipMoney } from '@/lib/money'
import { shareAxis } from '@/lib/investShareSeries'
import { ASSET_CLASS_LABEL, ASSET_CLASS_ORDER, assetClassColor, type AssetClass } from '@/lib/labels'
import { isolateClass, sortTipItems, negativePart, negativeSeries, positivePart, positiveSeries, type ClassRow } from '@/lib/history'

// Chart geometry takes plain numbers (see toPlotNumber in money.ts); every number shown as an exact
// amount elsewhere is still formatted from the original decimal string.

const percentFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const AXIS = { fill: 'var(--muted-foreground)', fontSize: 12 }

interface TipItem {
  name?: string | number
  value?: number | string
  color?: string
}

export function ChartTooltip({ active, payload, label, format = formatTooltipMoney, approx }: { active?: boolean; payload?: readonly TipItem[]; label?: string | number; format?: (v: number) => string; approx?: Record<string, string> }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-(--radius) border border-border bg-card px-3 py-2 text-sm text-card-foreground shadow-lg">
      <div className="mb-1 font-medium">{formatDate(String(label))}</div>
      {sortTipItems(payload).map((p) => (
        <div key={String(p.name)} className="num flex items-center justify-between gap-6">
          <span className="flex items-center gap-2 text-muted-foreground">
            <span className="size-2 rounded-full" style={{ background: p.color }} />
            {p.name}
          </span>
          <span>{format(Number(p.value))}</span>
        </div>
      ))}
      {approx?.[String(label)] && <div className="mt-1 text-xs text-muted-foreground">Converted at the {formatDate(approx[String(label)])} rate</div>}
    </div>
  )
}

export interface NetWorthPoint {
  date: string
  /** Net worth; null on a date that only has an invest-portfolio point. */
  value: number | null
  /** The investment portfolio; the second series is drawn only when some point has it. */
  invest?: number | null
}

/** The dashed grey invest line of the net worth chart. */
const INVEST_LINE = 'var(--muted-foreground)'

function HeroLegend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Chart legend">
      <li className="flex items-center gap-1.5">
        <span className="h-[1.5px] w-3 rounded-full bg-foreground" aria-hidden />
        Net worth
      </li>
      <li className="flex items-center gap-1.5">
        <span className="w-3 border-t-[1.5px] border-dashed" style={{ borderColor: INVEST_LINE }} aria-hidden />
        Invest portfolio
      </li>
    </ul>
  )
}

/** A dot on the newest point only (drawn on that one index). */
function endDot(last: number) {
  return (p: { cx?: number; cy?: number; index?: number }) =>
    p.index === last && p.cx !== undefined && p.cy !== undefined ? <circle key={`dot-${p.index}`} cx={p.cx} cy={p.cy} r={3.5} fill="var(--foreground)" /> : <g key={`dot-${p.index}`} />
}

function lastIndex<T>(rows: readonly T[], has: (r: T) => boolean): number {
  for (let i = rows.length - 1; i >= 0; i--) if (has(rows[i])) return i
  return -1
}

const HERO_MARGIN = { top: 8, right: 0, bottom: 0, left: 0 }
const HERO_Y = { orientation: 'right' as const, tick: AXIS, tickLine: false, axisLine: false, width: 56 }

/** Net worth as a thin line, and when `data` carries it, the investment portfolio as a dashed grey line. */
export function NetWorthChart({ data, height = 200, ccy = 'RUB', approx }: { data: NetWorthPoint[]; height?: number; ccy?: string; approx?: Record<string, string> }) {
  const hasInvest = data.some((p) => p.invest != null)
  const lastNet = lastIndex(data, (p) => p.value != null)
  return (
    <div className="flex flex-col gap-3">
      <div style={{ height }} role="img" aria-label={hasInvest ? 'Net worth and investment portfolio over time' : 'Net worth over time'}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={HERO_MARGIN}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="date" tick={AXIS} tickLine={false} axisLine={false} minTickGap={64} tickFormatter={(d: string) => formatDate(d, 'short')} />
            <YAxis {...HERO_Y} domain={['auto', 'auto']} tickFormatter={(v: number) => formatCompact(v, ccy)} />
            <Tooltip content={<ChartTooltip format={(v) => formatTooltipMoney(v, ccy)} approx={approx} />} />
            {hasInvest && <Line type="monotone" dataKey="invest" name="Invest portfolio" stroke={INVEST_LINE} strokeWidth={1.5} strokeDasharray="4 4" dot={false} connectNulls isAnimationActive={false} />}
            <Line type="monotone" dataKey="value" name="Net worth" stroke="var(--foreground)" strokeWidth={1.75} dot={endDot(lastNet)} connectNulls isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {hasInvest && <HeroLegend />}
    </div>
  )
}

/** The Invest mode's hero chart: the investment portfolio alone, as a thin line (it includes the manual monthly points). */
export function InvestChart({ data, height = 200, ccy = 'RUB', approx }: { data: { date: string; value: number }[]; height?: number; ccy?: string; approx?: Record<string, string> }) {
  return (
    <div style={{ height }} role="img" aria-label="Invest portfolio over time">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={HERO_MARGIN}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="date" tick={AXIS} tickLine={false} axisLine={false} minTickGap={64} tickFormatter={(d: string) => formatDate(d, 'short')} />
          <YAxis {...HERO_Y} domain={['auto', 'auto']} tickFormatter={(v: number) => formatCompact(v, ccy)} />
          <Tooltip content={<ChartTooltip format={(v) => formatTooltipMoney(v, ccy)} approx={approx} />} />
          <Line type="monotone" dataKey="value" name="Invest portfolio" stroke="var(--foreground)" strokeWidth={1.75} dot={endDot(data.length - 1)} connectNulls isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function ShareTooltip({ active, payload, label }: { active?: boolean; payload?: readonly TipItem[]; label?: string | number }) {
  if (!active || !payload?.length) return null
  return (
    <div className="num rounded-(--radius) border border-border bg-card px-3 py-2 text-sm text-card-foreground shadow-lg">
      {formatDate(String(label))} · {formatPercent(String(payload[0].value))}
    </div>
  )
}

/** The invest portfolio's share of net worth as a line; `data` values are percents (0 to 100). */
export function ShareChart({ data, height = 200 }: { data: { date: string; value: number }[]; height?: number }) {
  const axis = shareAxis(data.map((p) => p.value))
  return (
    <div style={{ height }} role="img" aria-label="Invest portfolio share of net worth over time">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={HERO_MARGIN}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="date" tick={AXIS} tickLine={false} axisLine={false} minTickGap={64} tickFormatter={(d: string) => formatDate(d, 'short')} />
          <YAxis {...HERO_Y} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => `${percentFmt.format(v)}%`} />
          <Tooltip content={<ShareTooltip />} />
          <Line type="monotone" dataKey="value" name="Share of net worth" stroke="var(--foreground)" strokeWidth={1.75} dot={endDot(data.length - 1)} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

/**
 * The dynamics chart: assets stacked, liabilities as their own series below zero (a separate stack, so they never
 * eat into the assets). With `isolated` set it shows that one class as a single line instead.
 */
export function ClassHistoryChart({
  rows,
  isolated,
  mode = 'amount',
  ccy = 'RUB',
  approx,
  height = 320,
  order = ASSET_CLASS_ORDER,
}: {
  rows: ClassRow[]
  isolated: AssetClass | null
  /** `percent`: rows hold shares of total assets (0 to 100), drawn as a 100% stack; liabilities are not drawn. */
  mode?: 'amount' | 'percent'
  /** Currency of the amounts in `rows` (amount mode). */
  ccy?: string
  /** Weeks converted with a neighbouring date's rate: week date to the date of the rate used (tooltip note). */
  approx?: Record<string, string>
  height?: number
  /** Stack order, bottom layer first (colours are pinned per class, so the order never recolours). */
  order?: readonly AssetClass[]
}) {
  const percent = mode === 'percent'
  const fmt = percent ? (v: number) => `${percentFmt.format(v)}%` : (v: number) => formatCompact(v, ccy)
  const common = (
    <>
      <CartesianGrid vertical={false} stroke="var(--border)" />
      <XAxis dataKey="date" tick={AXIS} tickLine={false} axisLine={false} minTickGap={64} tickFormatter={(d: string) => formatDate(d, 'short')} />
      <YAxis
        tick={AXIS}
        tickLine={false}
        axisLine={false}
        width={64}
        domain={percent && !isolated ? [0, 100] : undefined}
        tickFormatter={(v: number) => fmt(v)}
      />
      <Tooltip content={<ChartTooltip format={percent ? fmt : (v) => formatTooltipMoney(v, ccy)} approx={percent ? undefined : approx} />} />
    </>
  )
  const margin = { top: 8, right: 8, bottom: 0, left: 0 }
  if (isolated) {
    return (
      <div style={{ height }} role="img" aria-label={percent ? `${ASSET_CLASS_LABEL[isolated]} share of assets over time` : `${ASSET_CLASS_LABEL[isolated]} over time`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={isolateClass(rows, isolated)} margin={margin}>
            {common}
            <ReferenceLine y={0} stroke="var(--border)" />
            <Line type="monotone" dataKey="value" name={ASSET_CLASS_LABEL[isolated]} stroke={assetClassColor(isolated)} strokeWidth={2.5} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    )
  }
  return (
    <div style={{ height }} role="img" aria-label={percent ? 'Share of total assets by asset class over time' : 'Value by asset class over time, liabilities below zero'}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={margin}>
          {common}
          <ReferenceLine y={0} stroke="var(--border)" />
          {positiveSeries(order).map((c) => (
            <Area key={c} type="monotone" dataKey={(r: ClassRow) => positivePart(r, c)} name={ASSET_CLASS_LABEL[c]} stackId="assets" stroke={assetClassColor(c)} fill={assetClassColor(c)} fillOpacity={0.9} strokeWidth={0} isAnimationActive={false} />
          ))}
          {negativeSeries(rows, order).filter((c) => !percent || c !== 'liability').map((c) => (
            <Area key={`neg-${c}`} type="monotone" dataKey={(r: ClassRow) => negativePart(r, c)} name={ASSET_CLASS_LABEL[c]} stackId="below-zero" stroke={assetClassColor(c)} fill={assetClassColor(c)} fillOpacity={c === 'liability' ? 0.5 : 0.9} strokeWidth={c === 'liability' ? 1.5 : 0} isAnimationActive={false} />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Legend that doubles as the isolate control: click a class to see it alone, click again to go back. */
export function ClassLegend({ classes, isolated, onToggle, label = 'Asset classes' }: { classes: AssetClass[]; isolated: AssetClass | null; onToggle: (c: AssetClass) => void; label?: string }) {
  return (
    <ul className="flex flex-wrap gap-x-2 gap-y-1 text-sm" aria-label={label}>
      {classes.map((c) => (
        <li key={c}>
          <button
            type="button"
            aria-pressed={isolated === c}
            onClick={() => onToggle(c)}
            className={`flex items-center gap-2 rounded-(--radius) px-2 py-1 transition-colors hover:bg-muted ${isolated === c ? 'bg-muted font-medium text-foreground' : isolated ? 'text-muted-foreground/60' : 'text-muted-foreground'}`}
          >
            <span className="size-2.5 rounded-sm" style={{ background: assetClassColor(c) }} aria-hidden />
            {ASSET_CLASS_LABEL[c]}
          </button>
        </li>
      ))}
    </ul>
  )
}
