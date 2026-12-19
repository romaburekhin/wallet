import type { ReactNode } from 'react'
import { formatDate, formatMoney, formatMonthDay, formatPercent, isNegative, roundsToZero, toPlotNumber } from '@/lib/money'
import type { PeriodKey } from '@/lib/classPeriods'
import { PERIOD_LABEL, type Waterfall, type WaterfallStep } from '@/lib/classWaterfall'
import { ASSET_CLASS_LABEL, assetClassColor, type AssetClass } from '@/lib/labels'
import { EmptyNotice } from '@/components/page'
import { cn } from '@/lib/utils'

/** Label, bar and amount columns; the bar column is the only one that stretches. */
const ROW = 'grid grid-cols-[minmax(6.5rem,150px)_minmax(0,1fr)_minmax(5rem,110px)] items-center gap-4'

const STEP_FILL = (down: boolean) => `color-mix(in oklab, var(--heat-${down ? 'negative' : 'positive'}) 55%, var(--card))`
const FULL_FILL = (down: boolean) => `var(--heat-${down ? 'negative' : 'positive'})`

interface Scale {
  /** Where a running total sits across the bar column, 0 to 100 (percent). */
  at: (v: number) => number
  /** The width of a stretch, in percent. */
  span: (a: number, b: number) => number
}

function scaleOf(steps: readonly WaterfallStep[], net: number): Scale {
  const points = [0, net, ...steps.flatMap((s) => [s.from, s.to])]
  const lo = Math.min(...points)
  const range = Math.max(...points) - lo || 1
  return { at: (v) => ((v - lo) / range) * 100, span: (a, b) => (Math.abs(b - a) / range) * 100 }
}

const FLAT_FILL = 'color-mix(in oklab, var(--muted-foreground) 45%, var(--card))'

/** The bar column of a row: the faint start line, and a bar from `from` to `to`. */
function BarCell({ scale, from, to, fill, children }: { scale: Scale; from: number; to: number; fill: string; children?: ReactNode }) {
  return (
    <div className="relative h-full">
      <div className="absolute inset-0" aria-hidden>
        <div className="absolute inset-y-0 w-px bg-border" style={{ left: `${scale.at(0)}%` }} />
        <div
          data-bar
          className="absolute top-1/2 h-5 -translate-y-1/2 rounded-[3px]"
          // The 3px minimum width must not push a bar at the right edge past the column.
          style={{ left: `min(${scale.at(Math.min(from, to))}%, calc(100% - 3px))`, width: `max(3px, ${scale.span(from, to)}%)`, background: fill }}
        />
      </div>
      {children}
    </div>
  )
}

/** Room a label needs beside its point, and how close two points may be before their labels would touch. */
const LABEL_ROOM = '3rem'
const CLOSE = 20

/**
 * The two small dates under the ends of the net change bar. Far apart, each is centred on its point (kept inside the
 * chart at the edges). Close together, the left one ends at its point and the right one starts at its own, so they
 * never overlap; both stay inside the chart.
 */
function EndLabels({ start, end }: { start?: { x: number; text: string }; end: { x: number; text: string } }) {
  const close = start !== undefined && Math.abs(start.x - end.x) < CLOSE
  const startIsLeft = start !== undefined && start.x <= end.x
  const place = (l: { x: number; text: string }, side: 'left' | 'right' | 'free') => {
    if (side === 'free') {
      const shift = l.x < 6 ? 'translate-x-0' : l.x > 94 ? '-translate-x-full' : '-translate-x-1/2'
      return { shift, left: `${l.x}%` }
    }
    return { shift: side === 'left' ? '-translate-x-full' : 'translate-x-0', left: `clamp(${LABEL_ROOM}, ${l.x}%, 100% - ${LABEL_ROOM})` }
  }
  const labels = [
    ...(start ? [{ ...start, ...place(start, close ? (startIsLeft ? 'left' : 'right') : 'free') }] : []),
    { ...end, ...place(end, close ? (startIsLeft ? 'right' : 'left') : 'free') },
  ]
  return (
    <>
      {labels.map((l) => (
        <span key={l.text} data-anchor={l.shift} className={cn('absolute bottom-0 text-xs whitespace-nowrap text-muted-foreground', l.shift)} style={{ left: l.left }}>
          {l.text}
        </span>
      ))}
    </>
  )
}

function ClassLabel({ step }: { step: WaterfallStep }) {
  const isClass = step.key in ASSET_CLASS_LABEL
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <span className={cn('size-2 shrink-0', isClass && 'rounded-full')} style={isClass ? { background: assetClassColor(step.key as AssetClass) } : undefined} aria-hidden />
      {step.label}
    </span>
  )
}

/**
 * The change of the total over one period as a waterfall: a bar per class (gains, then losses) laid end to end from the
 * start, the net change under them, and the start and end values in a footer. Each row is text too (label and amount).
 */
export function ClassWaterfall({ data, period, ccy, startDate, endDate }: { data: Waterfall | undefined; period: PeriodKey; ccy: string; startDate: string | undefined; endDate: string }) {
  if (!data) return <EmptyNotice>Not enough history for this period.</EmptyNotice>
  const net = toPlotNumber(data.delta)
  const flat = roundsToZero(data.delta)
  const down = isNegative(data.delta)
  const tone = flat ? 'text-muted-foreground' : down ? 'text-negative' : 'text-positive'
  const scale = scaleOf(data.steps, net)
  const signed = (v: string) => formatMoney(v, ccy, { digits: 0, signed: true })
  return (
    <div className="num flex flex-col gap-5 text-sm">
      <ul aria-label={`Change by asset class, ${PERIOD_LABEL[period]}`}>
        {data.steps.map((s) => (
          <li key={s.key} className={cn(ROW, 'h-10')}>
            <ClassLabel step={s} />
            <BarCell scale={scale} from={s.from} to={s.to} fill={STEP_FILL(isNegative(s.delta))} />
            <span className={cn('text-right', isNegative(s.delta) ? 'text-negative' : 'text-positive')}>{signed(s.delta)}</span>
          </li>
        ))}
        <li className={cn(ROW, 'h-16 border-t border-border pt-2 font-medium')}>
          <span>Net change</span>
          <BarCell scale={scale} from={0} to={net} fill={flat ? FLAT_FILL : FULL_FILL(down)}>
            {/* The ends of the net change: the baseline week at the start, Today at the end. */}
            <EndLabels start={startDate ? { x: scale.at(0), text: formatMonthDay(startDate) } : undefined} end={{ x: scale.at(net), text: 'Today' }} />
          </BarCell>
          <span className={cn('text-right', tone)}>{signed(data.delta)}</span>
        </li>
      </ul>
      <div className="flex flex-wrap items-start gap-x-8 gap-y-2 rounded-[calc(var(--radius)*0.7)] bg-muted px-4 py-3">
        <div className="flex flex-col">
          <span className="text-lg">{formatMoney(data.start, ccy, { digits: 0 })}</span>
          <span className="text-xs text-muted-foreground">{startDate ? formatDate(startDate) : 'Start'}</span>
        </div>
        <span className="pt-1 text-muted-foreground" aria-hidden>
          →
        </span>
        <div className="flex flex-col">
          <span className="text-lg">{formatMoney(data.end, ccy, { digits: 0 })}</span>
          <span className="text-xs text-muted-foreground">{formatDate(endDate)}</span>
        </div>
        <span className={cn('mt-0.5 rounded-full px-2.5 py-0.5 font-medium', flat ? 'bg-card text-muted-foreground' : down ? 'bg-negative-bg text-negative' : 'bg-positive-bg text-positive')}>
          {signed(data.delta)}
          {data.percent !== undefined && <span className="ml-1.5 font-normal">{formatPercent(data.percent, true)}</span>}
        </span>
      </div>
    </div>
  )
}
