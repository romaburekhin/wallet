import { Fragment, useId, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { formatMoney, formatPercent, isNegative } from '@/lib/money'
import type { PeriodCell, PeriodKey, PeriodRow } from '@/lib/classPeriods'
import { isTotalRow, loadPeriodSort, nextPeriodSort, savePeriodSort, sortPeriodRows, type PeriodSort, type PeriodSortKey } from '@/lib/classPeriodsSort'
import { SYMBOL } from '@/lib/dashboardDisplay'
import type { DisplayCcy } from '@/lib/displayCurrency'
import { cn, deltaClass } from '@/lib/utils'

const COLUMNS: { key: PeriodKey; label: string }[] = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'ytd', label: 'YTD' },
]

const NOT_COMPARABLE = 'Not comparable: the spreadsheet stored receivables and liabilities as one netted line'

/** A period's change as two cells: the signed amount, then the percent of the baseline. */
function PeriodCells({ cell, ccy, className }: { cell: PeriodCell; ccy: string; className: string }) {
  if (cell.kind !== 'value') {
    const dash = (
      <span className="text-muted-foreground" title={cell.kind === 'netted' ? NOT_COMPARABLE : undefined}>
        —
      </span>
    )
    return (
      <>
        <td className={cn('pl-6 text-right', className)}>{dash}</td>
        <td className={cn('pl-2 text-right', className)} />
      </>
    )
  }
  return (
    <>
      <td className={cn('pl-6 text-right font-medium', className, deltaClass(cell.delta))}>{formatMoney(cell.delta, ccy, { digits: 0, signed: true })}</td>
      <td className={cn('pl-2 text-right text-sm', className, deltaClass(cell.delta))}>{cell.percent !== undefined ? formatPercent(cell.percent, true) : '—'}</td>
    </>
  )
}

/** The value and the three period cells of a row, shared by class rows and the asset rows under them. */
function Figures({ row, ccy, border, compact }: { row: PeriodRow; ccy: string; border: string; compact?: boolean }) {
  const pad = compact ? 'py-1.5 text-[0.9375rem]' : 'py-2'
  return (
    <>
      <td className={cn('pl-3 text-right font-medium whitespace-nowrap', pad, border, isNegative(row.value) && 'text-negative')}>{formatMoney(row.value, ccy, { digits: 0 })}</td>
      {COLUMNS.map((c) => (
        <PeriodCells key={c.key} cell={row.cells[c.key]} ccy={ccy} className={cn('whitespace-nowrap', pad, border)} />
      ))}
    </>
  )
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
      <table className="num w-full border-separate border-spacing-0 text-base" aria-label={label}>
        <thead>
          <tr className="text-sm text-muted-foreground">
            <th scope="col" rowSpan={2} aria-sort={ariaSort(sort, 'label')} className="py-1 pr-3 text-left align-bottom font-normal">
              <SortButton sortKey="label" sort={sort} onSort={onSort}>
                Asset class
              </SortButton>
            </th>
            <th scope="col" rowSpan={2} aria-sort={ariaSort(sort, 'value')} className="py-1 pl-3 text-right align-bottom font-normal">
              <SortButton sortKey="value" sort={sort} onSort={onSort} right>
                Value
              </SortButton>
            </th>
            {COLUMNS.map((c) => (
              <th key={c.key} scope="colgroup" colSpan={2} className="pt-1 pl-6 text-center font-normal">
                {c.label}
              </th>
            ))}
          </tr>
          <tr className="text-xs text-muted-foreground">
            {COLUMNS.map((c) => (
              <Fragment key={c.key}>
                <th scope="col" aria-sort={ariaSort(sort, c.key)} className="pb-1 pl-6 text-right font-normal">
                  <SortButton sortKey={c.key} sort={sort} onSort={onSort} right>
                    <span aria-hidden>{SYMBOL[ccy as DisplayCcy] ?? ccy}</span>
                    <span className="sr-only">{c.label} change</span>
                  </SortButton>
                </th>
                <th scope="col" aria-sort={ariaSort(sort, `${c.key}Pct`)} className="pb-1 pl-2 text-right font-normal">
                  <SortButton sortKey={`${c.key}Pct`} sort={sort} onSort={onSort} right>
                    <span aria-hidden>%</span>
                    <span className="sr-only">{c.label} change, percent</span>
                  </SortButton>
                </th>
              </Fragment>
            ))}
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
                      {r.label}
                    </button>
                  ) : clickable ? (
                    <button type="button" aria-pressed={selected === r.key} className="text-left">
                      {r.label}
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
                      <th scope="row" title={child.title} aria-label={child.groupLabel ? `${child.label}, ${child.groupLabel}` : undefined} className="border-t border-border/60 py-1.5 pr-3 pl-5 text-left text-[0.9375rem] font-normal whitespace-nowrap">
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
