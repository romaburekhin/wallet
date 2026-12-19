import { useId, useState, type ReactNode } from 'react'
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
/** Asset bars inside an open class: a pale fill with a sign-coloured edge, so they stand apart from the class bars. */
const ASSET_FILL = (down: boolean) => `color-mix(in oklab, var(--heat-${down ? 'negative' : 'positive'}) 18%, var(--card))`
const ASSET_EDGE = (down: boolean) => `color-mix(in oklab, var(--heat-${down ? 'negative' : 'positive'}) 80%, var(--card))`

interface Scale {
  /** Where a running total sits across the bar column, 0 to 100 (percent). */
  at: (v: number) => number
  /** The width of a stretch, in percent. */
  span: (a: number, b: number) => number
}

/** The scale covers the class steps, the net change and the assets of the classes that are open (closed ones stay out, so a rebalance inside a class cannot shrink the collapsed chart). */
function scaleOf(steps: readonly WaterfallStep[], net: number, open: ReadonlySet<string>): Scale {
  const points = [0, net, ...steps.flatMap((s) => [s.from, s.to, ...(open.has(s.key) ? (s.children ?? []).flatMap((c) => [c.from, c.to]) : [])])]
  const lo = Math.min(...points)
  const range = Math.max(...points) - lo || 1
  return { at: (v) => ((v - lo) / range) * 100, span: (a, b) => (Math.abs(b - a) / range) * 100 }
}

const FLAT_FILL = 'color-mix(in oklab, var(--muted-foreground) 45%, var(--card))'

/** The bar column of a row: the faint start line, and a bar from `from` to `to`. */
function BarCell({ scale, from, to, fill, edge, thin = false, children }: { scale: Scale; from: number; to: number; fill: string; edge?: string; thin?: boolean; children?: ReactNode }) {
  return (
    <div className="relative h-full">
      <div className="absolute inset-0" aria-hidden>
        <div className="absolute inset-y-0 w-px bg-border" style={{ left: `${scale.at(0)}%` }} />
        <div
          data-bar
          className={cn('absolute top-1/2 -translate-y-1/2 rounded-[3px]', thin ? 'h-3.5' : 'h-5')}
          // The 3px minimum width must not push a bar at the right edge past the column.
          style={{ left: `min(${scale.at(Math.min(from, to))}%, calc(100% - 3px))`, width: `max(3px, ${scale.span(from, to)}%)`, background: fill, boxShadow: edge ? `inset 0 0 0 1.5px ${edge}` : undefined }}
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
    <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
      <span className={cn('size-2 shrink-0', isClass && 'rounded-full')} style={isClass ? { background: assetClassColor(step.key as AssetClass) } : undefined} aria-hidden />
      <span className="min-w-0 truncate" title={step.label}>
        {step.label}
      </span>
    </span>
  )
}

/**
 * The change of the total over one period as a waterfall: a bar per class (gains, then losses) laid end to end from the
 * start, the net change under them, and the start and end values in a footer. Each row is text too (label and amount).
 */
export function ClassWaterfall({ data, period, ccy, startDate, endDate }: { data: Waterfall | undefined; period: PeriodKey; ccy: string; startDate: string | undefined; endDate: string }) {
  const uid = useId()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = (key: string) =>
    setOpen((o) => {
      const next = new Set(o)
      if (!next.delete(key)) next.add(key)
      return next
    })
  if (!data) return <EmptyNotice>Not enough history for this period.</EmptyNotice>
  const net = toPlotNumber(data.delta)
  const flat = roundsToZero(data.delta)
  const down = isNegative(data.delta)
  const tone = flat ? 'text-muted-foreground' : down ? 'text-negative' : 'text-positive'
  const scale = scaleOf(data.steps, net, open)
  const signed = (v: string) => formatMoney(v, ccy, { digits: 0, signed: true })
  return (
    <div className="num flex flex-col gap-5 text-sm">
      <ul aria-label={`Change by asset class, ${PERIOD_LABEL[period]}`}>
        {data.steps.map((s) => {
          const kids = s.children ?? []
          const expanded = kids.length > 0 && open.has(s.key)
          const listId = `${uid}-${s.key}-assets`
          return (
            <li key={s.key}>
              <div className={cn(ROW, 'h-10')}>
                {kids.length > 0 ? (
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={expanded ? listId : undefined}
                    onClick={() => toggle(s.key)}
                    className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm text-left outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span aria-hidden className={cn('inline-block w-3 shrink-0 text-xs text-muted-foreground transition-transform', expanded && 'rotate-90')}>
                      ▸
                    </span>
                    <ClassLabel step={s} />
                  </button>
                ) : (
                  <ClassLabel step={s} />
                )}
                <BarCell scale={scale} from={s.from} to={s.to} fill={STEP_FILL(isNegative(s.delta))} />
                <span className={cn('text-right', isNegative(s.delta) ? 'text-negative' : 'text-positive')}>{signed(s.delta)}</span>
              </div>
              {expanded && (
                <ul id={listId} aria-label={`${s.label} assets`}>
                  {kids.map((c) => (
                    <li key={c.key} className={cn(ROW, 'h-8 text-sm')}>
                      <span className="min-w-0 truncate pl-5" title={c.title ?? c.label}>
                        {c.label}
                      </span>
                      <BarCell thin scale={scale} from={c.from} to={c.to} fill={ASSET_FILL(isNegative(c.delta))} edge={ASSET_EDGE(isNegative(c.delta))} />
                      <span className={cn('text-right text-sm', isNegative(c.delta) ? 'text-negative' : 'text-positive')}>{signed(c.delta)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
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
