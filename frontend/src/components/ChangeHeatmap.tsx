import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { cellLabel, heatBackground, monthLabels, type Heatmap, type HeatmapCell } from '@/lib/changeHeatmap'
import type { DisplayCcy } from '@/lib/displayCurrency'
import { assetClassColor } from '@/lib/labels'
import { formatMoney, formatMonthDay, formatPercent } from '@/lib/money'
import { type ChangeMode } from '@/lib/weeklyChanges'

const LABEL_WIDTH = '7.5rem'
/** Invest mode: asset names with a class dot need a little more room. */
const LABEL_WIDTH_INVEST = '12rem'
/** Narrowest a column gets before the grid scrolls inside its card: wide enough for "+₽232.6K" when text is shown. */
const MIN_COL_TEXT = '3.5rem'
const MIN_COL_PLAIN = '3px'

/** The signed value of a cell as the tooltip and the accessible label say it. */
function cellValue(cell: HeatmapCell, mode: ChangeMode, ccy: string): string {
  const change = cell.change
  if (!change) return cell.missing === 'netted' ? 'not comparable: receivables are netted in one of the two weeks' : 'no comparison available'
  return mode === 'percent' && change.percent !== undefined ? formatPercent(change.percent, true) : formatMoney(change.delta, ccy, { digits: 0, signed: true })
}

const isApprox = (cell: HeatmapCell, approx: Record<string, string>) => Boolean(cell.change && (approx[cell.change.date] || approx[cell.change.previousDate]))

/** The rule below the first row (net worth, or the invest total). */
const separated = (index: number) => index === 1

interface Pos {
  r: number
  c: number
}

/**
 * Weekly change as a grid: one row per series, one column per week, green for up and red for down on one shared scale.
 * Plain CSS grid; cells are keyboard-navigable (arrow keys) and show the exact value in a tooltip.
 */
export function ChangeHeatmap({
  heatmap,
  mode,
  ccy,
  approx,
  showText,
  label,
}: {
  heatmap: Heatmap
  mode: ChangeMode
  ccy: DisplayCcy
  approx: Record<string, string>
  showText: boolean
  label: string
}) {
  const { dates, rows } = heatmap
  const labelWidth = rows.some((r) => r.kind === 'asset') ? LABEL_WIDTH_INVEST : LABEL_WIDTH
  const [active, setActive] = useState<Pos>({ r: 0, c: 0 })
  const [tip, setTip] = useState<(Pos & { x: number; y: number }) | null>(null)
  const outer = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const labels = monthLabels(dates)
  const scroller = useRef<HTMLDivElement>(null)
  // Where the grid scrolls (narrow screens) it starts at the newest weeks.
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [dates.length, showText])
  const template = `${labelWidth} repeat(${dates.length}, minmax(${showText ? MIN_COL_TEXT : MIN_COL_PLAIN}, 1fr))`
  // Dense grids (no text) use a 1px gap so 100+ weeks fit next to the labels; the width includes one gap per column.
  const gap = showText ? '0.125rem' : '1px'
  const gapClass = showText ? 'gap-0.5' : 'gap-px'
  const minWidth = `calc(${labelWidth} + ${dates.length} * (${showText ? MIN_COL_TEXT : MIN_COL_PLAIN} + ${gap}))`

  function show(el: HTMLElement, pos: Pos) {
    const o = outer.current?.getBoundingClientRect()
    const b = el.getBoundingClientRect()
    if (o) setTip({ ...pos, x: Math.max(80, Math.min(b.left - o.left + b.width / 2, o.width - 80)), y: b.top - o.top })
  }
  function onKey(e: KeyboardEvent<HTMLElement>, pos: Pos) {
    const delta: Record<string, Pos> = { ArrowLeft: { r: 0, c: -1 }, ArrowRight: { r: 0, c: 1 }, ArrowUp: { r: -1, c: 0 }, ArrowDown: { r: 1, c: 0 } }
    const d = delta[e.key]
    if (!d) return
    e.preventDefault()
    const next = { r: Math.max(0, Math.min(rows.length - 1, pos.r + d.r)), c: Math.max(0, Math.min(dates.length - 1, pos.c + d.c)) }
    grid.current?.querySelector<HTMLElement>(`[data-cell="${next.r}:${next.c}"]`)?.focus()
  }

  // The roving tab stop survives a smaller grid (shorter period, fewer rows): clamp it at render.
  const ar = Math.min(active.r, rows.length - 1)
  const ac = Math.min(active.c, dates.length - 1)
  const tipCell = tip ? rows[tip.r]?.cells[tip.c] : undefined
  return (
    <div ref={outer} className="relative">
      <div ref={scroller} className="overflow-x-auto pb-1">
        <div ref={grid} role="grid" aria-label={label} style={{ minWidth }} className={`flex flex-col ${gapClass}`} onMouseLeave={() => setTip(null)}>
          <div role="row" className={`grid h-5 ${gapClass} text-xs text-muted-foreground`} style={{ gridTemplateColumns: template }}>
            <span role="columnheader" aria-label="Series" className="sticky left-0 z-10 bg-card" />
            {dates.map((d) => (
              <span key={d} role="columnheader" aria-label={formatMonthDay(d, true)} className="relative">
                {labels.has(d) && (
                  <span className="num absolute left-0 whitespace-nowrap">
                    {labels.get(d)}
                  </span>
                )}
              </span>
            ))}
          </div>
          {rows.map((row, r) => (
            <div key={row.key} role="row" className={`grid ${gapClass} ${separated(r) ? 'mt-2 border-t border-border pt-2' : ''}`} style={{ gridTemplateColumns: template }}>
              <span
                role="rowheader"
                title={row.title}
                aria-label={row.kind === 'asset' && row.groupLabel ? `${row.label}, ${row.groupLabel}` : undefined}
                className="sticky left-0 z-10 flex items-center gap-2 bg-card pr-2 text-sm text-card-foreground"
              >
                {row.kind === 'asset' && row.group && <span className="size-2 shrink-0 rounded-full" style={{ background: assetClassColor(row.group) }} aria-hidden />}
                <span className="truncate">{row.label}</span>
              </span>
              {row.cells.map((cell, c) => {
                const approximate = isApprox(cell, approx)
                const text = `${row.label}, ${formatMonthDay(cell.date, true)}: ${approximate ? 'approximately ' : ''}${cellValue(cell, mode, ccy)}`
                const missing = Boolean(cell.missing)
                return (
                  <div
                    key={cell.date}
                    role="gridcell"
                    tabIndex={ar === r && ac === c ? 0 : -1}
                    data-cell={`${r}:${c}`}
                    data-missing={cell.missing}
                    aria-label={text}
                    onFocus={(e) => {
                      setActive({ r, c })
                      show(e.currentTarget, { r, c })
                    }}
                    onBlur={() => setTip(null)}
                    onMouseEnter={(e) => show(e.currentTarget, { r, c })}
                    onKeyDown={(e) => onKey(e, { r, c })}
                    style={{ background: heatBackground(cell.intensity) }}
                    className={`num flex ${showText ? 'h-9 flex-col' : row.kind === 'asset' ? 'h-6' : 'h-8'} items-center justify-center overflow-hidden ${showText ? 'rounded-[4px]' : 'rounded-[1px]'} text-[11px] leading-[13px] outline-offset-1 focus-visible:outline-2 focus-visible:outline-ring ${
                      missing
                        ? 'border border-dotted border-muted-foreground/50 text-card-foreground'
                        : cell.intensity === 0
                          ? 'border border-border bg-card text-muted-foreground'
                          : cell.intensity > 0
                            ? 'text-positive'
                            : 'text-negative'
                    }`}
                  >
                    {showText && cell.change ? (
                      <>
                        <span>{cellLabel(cell.change, mode, ccy)}</span>
                        {mode === 'amount' && cell.intensity !== 0 && <span>{cellLabel(cell.change, 'percent', ccy)}</span>}
                      </>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </div>
      {tip && tipCell && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20 w-max max-w-64 -translate-x-1/2 -translate-y-full rounded-(--radius) border border-border bg-card px-3 py-2 text-sm text-card-foreground shadow-lg"
          style={{ left: tip.x, top: tip.y - 6 }}
        >
          <div className="font-medium">{rows[tip.r].label}</div>
          <div className="text-muted-foreground">{formatMonthDay(tipCell.date, true)}</div>
          <div className={`num ${tipCell.missing || tipCell.intensity === 0 ? 'text-muted-foreground' : ''}`}>
            {isApprox(tipCell, approx) && <span aria-label="Approximate">≈ </span>}
            {cellValue(tipCell, mode, ccy)}
          </div>
        </div>
      )}
    </div>
  )
}
