import { useInterestSummary } from '@/api/hooks'
import { ErrorNotice } from '@/components/page'
import { Card, CardTitle } from '@/components/ui/card'
import { formatMoney } from '@/lib/money'
import { MONTH_LABELS } from '@/lib/plan'
import { cn } from '@/lib/utils'

/** Whole rubles as plain digits; the title names the currency. */
const rubles = (value: string) => formatMoney(value, 'RUB', { digits: 0, symbol: false })

/** A month with no entries shows a dash; the screen reader hears that there is nothing. */
const Month = ({ value }: { value: string | null }) =>
  value === null ? (
    <>
      <span aria-hidden>&mdash;</span>
      <span className="sr-only">no entries</span>
    </>
  ) : (
    rubles(value)
  )

const YEAR_DIVIDER = 'border-l border-foreground/25'

const OPEN = 'cursor-pointer rounded-(--radius) px-1 -mx-1 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring'

/**
 * Interest received in a year by category: a row per category (largest year total first), a column per month and the
 * year, with a Total row. Not shown while the year has no entries. Every number comes from the API. With `onOpenMonth`,
 * a month's header and its Total cell open that month's entries.
 */
export function InterestSummaryCard({ year, onOpenMonth }: { year: number; onOpenMonth?: (month: number) => void }) {
  const query = useInterestSummary(year)
  if (query.data === undefined) return query.isError ? <ErrorNotice error={query.error} what="the interest summary" /> : null
  const summary = query.data
  if (summary.rows.length === 0) return null
  return (
    <Card className="flex flex-col gap-4">
      <CardTitle>
        Interest received by category<span aria-hidden>, ₽</span>
        <span className="sr-only">, in rubles</span>
      </CardTitle>
      <div className="overflow-x-auto">
        <table className="num w-full min-w-[44rem] border-collapse text-sm" aria-label={`Interest received by category in ${year}`}>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="sticky left-0 bg-card px-1.5 pb-1.5 pt-1 text-left font-medium text-muted-foreground">
                Category
              </th>
              {MONTH_LABELS.map((label, i) => (
                <th key={label} scope="col" className="px-1.5 pb-1.5 pt-1 text-right font-medium text-muted-foreground">
                  {onOpenMonth ? (
                    <button type="button" className={OPEN} aria-label={`${label}, open interest entries`} title={`Open the interest entries of ${label}`} onClick={() => onOpenMonth(i + 1)}>
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                </th>
              ))}
              <th scope="col" className={cn('px-1.5 pb-1.5 pt-1 text-right font-medium text-muted-foreground', YEAR_DIVIDER)}>
                Year
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {summary.rows.map((row) => (
              <tr key={row.category_id} data-category={row.category_id}>
                <th scope="row" className="sticky left-0 whitespace-nowrap bg-card px-1.5 py-1.5 text-left font-medium">
                  {row.category_name}
                </th>
                {row.months.map((value, i) => (
                  <td key={MONTH_LABELS[i]} className={cn('whitespace-nowrap px-1.5 py-1.5 text-right', value === null && 'text-muted-foreground')}>
                    <Month value={value} />
                  </td>
                ))}
                <td className={cn('whitespace-nowrap px-1.5 py-1.5 text-right font-medium', YEAR_DIVIDER)}>{rubles(row.total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-border font-semibold">
              <th scope="row" className="sticky left-0 bg-card px-1.5 py-1.5 text-left">
                Total
              </th>
              {summary.month_totals.map((value, i) => (
                <td key={MONTH_LABELS[i]} className={cn('whitespace-nowrap px-1.5 py-1.5 text-right', value === null && 'font-normal text-muted-foreground')}>
                  {onOpenMonth ? (
                    <button
                      type="button"
                      className={OPEN}
                      aria-label={`${MONTH_LABELS[i]} total ${value === null ? 'no entries' : rubles(value)}, open interest entries`}
                      onClick={() => onOpenMonth(i + 1)}
                    >
                      <Month value={value} />
                    </button>
                  ) : (
                    <Month value={value} />
                  )}
                </td>
              ))}
              <td className={cn('whitespace-nowrap px-1.5 py-1.5 text-right', YEAR_DIVIDER)}>{rubles(summary.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  )
}
