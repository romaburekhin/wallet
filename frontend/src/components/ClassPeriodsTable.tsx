import { Fragment, useId, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { formatMoney, formatPercent, isNegative, roundsToZero } from '@/lib/money'
import type { PeriodCell, PeriodKey, PeriodRow } from '@/lib/classPeriods'
import { isTotalRow, loadPeriodSort, nextPeriodSort, savePeriodSort, sortPeriodRows, type PeriodSort, type PeriodSortKey } from '@/lib/classPeriodsSort'
import { ASSET_CLASS_LABEL, assetClassColor, type AssetClass } from '@/lib/labels'
import { cn } from '@/lib/utils'

const COLUMNS: { key: PeriodKey; label: string }[] = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'm3', label: '3M' },
  { key: 'm6', label: '6M' },
  { key: 'ytd', label: 'YTD' },
]

const NOT_COMPARABLE = 'Not comparable: the spreadsheet stored receivables and liabilities as one netted line'

/** Bar length in px from the percent change: a floor so a tiny move still shows, a cap so a big one stays in its cell. */
function barWidth(percent: string | undefined): number {
  const n = percent === undefined ? 0 : Math.abs(Number(percent))
  return Math.min(40, Math.max(10, Number.isFinite(n) ? n * 1.6 : 10))
}

/** A period's change as one cell: a small mint or coral bar (the heatmap's full-strength colours, so it reads in every theme), the signed amount, and the percent of the baseline under it. */
function PeriodCellView({ cell, ccy, className }: { cell: PeriodCell; ccy: string; className: string }) {
  if (cell.kind !== 'value') {
    return (
      <td className={cn('pl-4', className)}>
        <span className="text-muted-foreground" title={cell.kind === 'netted' ? NOT_COMPARABLE : undefined}>
          —
        </span>
      </td>
    )
  }
  const down = isNegative(cell.delta)
  // A change that rounds to zero is greyed and has no bar, so it does not read as growth.
  const flat = roundsToZero(cell.delta)
  return (
    <td className={cn('pl-4', className)}>
      <div className="flex items-center gap-2">
        <span className="flex h-2.5 w-10 shrink-0 items-center" aria-hidden>
          {!flat && <span data-bar={down ? 'down' : 'up'} className={cn('h-2.5 rounded-r-[3px]', down ? 'bg-(--heat-negative)' : 'bg-(--heat-positive)')} style={{ width: barWidth(cell.percent) }} />}
        </span>
        <span className={cn('flex flex-col', flat && 'text-muted-foreground')}>
          <span>{formatMoney(cell.delta, ccy, { digits: 0, signed: true })}</span>
          <span className="text-[11px] leading-[13px] text-muted-foreground">{cell.percent !== undefined ? formatPercent(cell.percent, true) : '—'}</span>
        </span>
      </div>
    </td>
  )
}

/** The three period cells and the current value (right-aligned) of a row, shared by class rows and the asset rows under them. */
function Figures({ row, ccy, border, compact }: { row: PeriodRow; ccy: string; border: string; compact?: boolean }) {
  const pad = compact ? 'py-1.5' : 'py-2.5'
  return (
    <>
      {COLUMNS.map((c) => (
        <PeriodCellView key={c.key} cell={row.cells[c.key]} ccy={ccy} className={cn('whitespace-nowrap', pad, border)} />
      ))}
      <td className={cn('pl-3 text-right whitespace-nowrap', pad, border, isNegative(row.value) && 'text-negative')}>{formatMoney(row.value, ccy, { digits: 0 })}</td>
    </>
  )
}

/** The dot of a class row in the class's own colour; the total row and asset rows have none. */
function ClassDot({ rowKey }: { rowKey: string }) {
  if (!(rowKey in ASSET_CLASS_LABEL)) return null
  return <span className="size-2 shrink-0 rounded-full" style={{ background: assetClassColor(rowKey as AssetClass) }} aria-hidden />
}

const ariaSort = (sort: PeriodSort, key: PeriodSortKey) => (sort?.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined)

/** A column header that sorts the table; the arrow shows on the active column only. */
function SortButton({ sortKey, sort, onSort, right, children }: { sortKey: PeriodSortKey; sort: PeriodSort; onSort: (key: PeriodSortKey) => void; right?: boolean; children: ReactNode }) {
  const active = sort?.key === sortKey
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={cn('inline-flex cursor-pointer items-center gap-0.5 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring', right && 'flex-row-reverse', active && 'text-foreground')}
    >
      <span>{children}</span>
      {active && (sort.dir === 'asc' ? <ArrowUp className="size-3 shrink-0" aria-hidden /> : <ArrowDown className="size-3 shrink-0" aria-hidden />)}
    </button>
  )
}

/**
 * Value and week, month and year-to-date change per asset class, then the total row (Net worth, or the Invest portfolio).
 * By default a class row is clickable and isolates the class (the caller owns that state). With `expandable`, a row that has
 * `children` is a disclosure button instead: it opens the rows of its assets underneath. Amounts are display-currency
 * strings, already converted. A header click sorts the rows (the total stays last, assets sort under their class); with
 * `sortId` the choice is remembered in the browser.
 */
export function ClassPeriodsTable({
  rows,
  ccy = 'RUB',
  selected,
  onSelect,
  expandable = false,
  label = 'Changes by asset class',
  sortId,
}: {
  rows: PeriodRow[]
  ccy?: string
  selected?: string | null
  onSelect?: (key: string) => void
  expandable?: boolean
  label?: string
  /** Remembers the sort under this name (one per table on the page). */
  sortId?: string
}) {
  const uid = useId()
  const [sort, setSort] = useState<PeriodSort>(() => loadPeriodSort(sortId))
  const onSort = (key: PeriodSortKey) => {
    const next = nextPeriodSort(sort, key)
    setSort(next)
    savePeriodSort(sortId, next)
  }
  const shown = sortPeriodRows(rows, sort)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = (key: string) =>
    setOpen((cur) => {
      const next = new Set(cur)
      if (!next.delete(key)) next.add(key)
      return next
    })
  return (
    <div className="overflow-x-auto">
      <table className="num w-full min-w-[860px] border-separate border-spacing-0 text-sm" aria-label={label}>
        <thead>
          <tr className="text-sm text-muted-foreground">
            <th scope="col" aria-sort={ariaSort(sort, 'label')} className="border-b border-border py-2.5 pr-3 text-left font-normal">
              <SortButton sortKey="label" sort={sort} onSort={onSort}>
                Asset class
              </SortButton>
            </th>
            {COLUMNS.map((c) => (
              <th key={c.key} scope="col" aria-sort={ariaSort(sort, c.key) ?? ariaSort(sort, `${c.key}Pct`)} className="border-b border-border py-2.5 pl-4 text-left font-normal">
                <span className="inline-flex items-center gap-2">
                  <SortButton sortKey={c.key} sort={sort} onSort={onSort}>
                    <span aria-hidden>{c.label}</span>
                    <span className="sr-only">{c.label} change</span>
                  </SortButton>
                  <SortButton sortKey={`${c.key}Pct`} sort={sort} onSort={onSort}>
                    <span aria-hidden>%</span>
                    <span className="sr-only">{c.label} change, percent</span>
                  </SortButton>
                </span>
              </th>
            ))}
            <th scope="col" aria-sort={ariaSort(sort, 'value')} className="border-b border-border py-2.5 pl-3 text-right font-normal">
              <SortButton sortKey="value" sort={sort} onSort={onSort} right>
                Value
              </SortButton>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => {
            const total = isTotalRow(r)
            const disclosure = expandable && !total && (r.children?.length ?? 0) > 0
            const expanded = disclosure && open.has(r.key)
            const clickable = !total && (disclosure || (!expandable && onSelect !== undefined))
            const border = total ? 'border-t-2 border-border font-semibold' : 'border-t border-border'
            return (
              <Fragment key={r.key}>
              <tr
                onClick={clickable ? () => (disclosure ? toggle(r.key) : onSelect?.(r.key)) : undefined}
                className={cn(clickable && 'cursor-pointer hover:bg-muted/60', !total && !expandable && selected === r.key && 'bg-muted')}
              >
                <th scope="row" className={cn('py-2 pr-3 text-left font-normal whitespace-nowrap', border)}>
                  {disclosure ? (
                    <button type="button" aria-expanded={expanded} aria-controls={expanded ? (r.children ?? []).map((c) => `${uid}-${c.key}`).join(' ') : undefined} className="flex items-center gap-2 rounded-sm text-left outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
                      <span aria-hidden className={cn('inline-block w-3 text-xs text-muted-foreground transition-transform', expanded && 'rotate-90')}>
                        ▸
                      </span>
                      <ClassDot rowKey={r.key} />
                      {r.label}
                    </button>
                  ) : clickable ? (
                    <button type="button" aria-pressed={selected === r.key} className="text-left">
                      <span className="inline-flex items-center gap-2"><ClassDot rowKey={r.key} />{r.label}</span>
                    </button>
                  ) : (
                    r.label
                  )}
                </th>
                <Figures row={r} ccy={ccy} border={border} />
              </tr>
              {expanded
                ? (r.children ?? []).map((child) => (
                    <tr key={child.key} id={`${uid}-${child.key}`}>
                      <th scope="row" title={child.title} aria-label={child.groupLabel ? `${child.label}, ${child.groupLabel}` : undefined} className="border-t border-border/60 py-1.5 pr-3 pl-5 text-left text-sm font-normal whitespace-nowrap">
                        {child.label}
                      </th>
                      <Figures row={child} ccy={ccy} border="border-t border-border/60" compact />
                    </tr>
                  ))
                : null}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
