import { decimalAbs, decimalSub, formatDate, formatMoney, formatMonthDay, formatPercent, formatPoints, isFlat, isFlatPoints, isNegative, isZero, percentOf } from '@/lib/money'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export interface Delta {
  label: 'Week' | 'Month' | 'YTD'
  /** Baseline net worth, already converted by the caller at the baseline's own date. Undefined: no baseline, shown as a dash. */
  previous?: string
  /** Date of the baseline snapshot (YYYY-MM-DD), shown as "since Nov 14". */
  date?: string
  /** Invest mode: change of the invest share in percentage points ("0.4"); undefined shows a dash when a share is shown. */
  shareChange?: string
}

interface Props {
  /** Invest mode: the portfolio's share of net worth in percent ("39.8123"), shown under the big number. */
  share?: string
  netWorth: string
  /** Date of the latest snapshot; a baseline date shows its year only when the year differs from this one. */
  latestDate: string
  /** Delta rows in display order; a period without a baseline is simply left out. */
  deltas?: Delta[]
  label?: string
  /** Optional control shown at the right of the label row (e.g. the Invest chart switcher). */
  action?: ReactNode
  /** Accessible name of the changes table. */
  deltaLabel?: string
  /** Currency the amounts are in (already converted by the caller). Default RUB. */
  ccy?: string
  /** Set when this week was converted with a neighbouring date's rate: that rate's date (shows a small approximate sign). */
  approxRateDate?: string
  /** A chart shown to the right of the figures, inside the same card. */
  chart?: ReactNode
}

/** The sign chip of a change: mint for up, coral for down, plain text when flat. */
export function ChangeChip({ tone, children }: { tone: 'up' | 'down' | 'flat'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'num inline-block rounded-md px-1.5 py-0.5 text-[11px] leading-[13px] font-semibold',
        tone === 'up' && 'bg-positive-bg text-positive',
        tone === 'down' && 'bg-negative-bg text-negative',
        tone === 'flat' && 'bg-muted text-muted-foreground',
      )}
    >
      {children}
    </span>
  )
}

/** One grid row: label, percent chip, signed amount, baseline date. Delta and percent are exact decimal math on the API strings. */
function DeltaRow({ netWorth, previous, label, date, latestDate, ccy, shareChange, showShare }: Delta & { netWorth: string; latestDate: string; ccy: string; showShare: boolean }) {
  const labelCell = (
    <th scope="row" className="w-[3.25rem] py-[3px] pr-2 text-left text-sm font-normal text-foreground">
      {label}
    </th>
  )
  if (previous === undefined || date === undefined) {
    return (
      <tr>
        {labelCell}
        <td className="py-[3px] text-sm text-muted-foreground">—</td>
        <td />
        <td />
        {showShare && <td className="py-[3px] pl-3 text-right text-sm text-muted-foreground">—</td>}
      </tr>
    )
  }
  const delta = decimalSub(netWorth, previous)
  // Percent change divides by |previous| so the sign follows the delta; hidden when previous is zero.
  const pct = !isZero(previous) ? percentOf(delta, decimalAbs(previous)) : undefined
  const flat = isFlat(delta)
  const down = isNegative(delta)
  return (
    <tr>
      {labelCell}
      <td className="py-[3px] pr-2 whitespace-nowrap">{!flat && pct ? <ChangeChip tone={down ? 'down' : 'up'}>{formatPercent(pct, true)}</ChangeChip> : null}</td>
      <td className="py-[3px] pr-2 text-sm whitespace-nowrap text-foreground">{flat ? <span className="text-muted-foreground">No change</span> : formatMoney(delta, ccy, { digits: 0, signed: true })}</td>
      <td className="py-[3px] text-left text-sm whitespace-nowrap text-muted-foreground">
        since {formatMonthDay(date, date.slice(0, 4) !== latestDate.slice(0, 4))}
      </td>
      {showShare && (
        <td className={cn('py-[3px] pl-3 text-right text-sm whitespace-nowrap', shareChange === undefined || isFlatPoints(shareChange) ? 'text-muted-foreground' : isNegative(shareChange) ? 'text-negative' : 'text-positive')}>
          {shareChange === undefined ? '—' : formatPoints(shareChange)}
        </td>
      )}
    </tr>
  )
}

/** The big number with its week, month and year-to-date changes under it; with `chart`, the chart sits to the right in the same card. */
export function NetWorthHero({ share, netWorth, latestDate, deltas = [], label = 'Net worth', deltaLabel = 'Net worth change', ccy = 'RUB', approxRateDate, action, chart }: Props) {
  return (
    <div className={chart ? 'grid items-start gap-[30px] lg:grid-cols-[minmax(0,425px)_minmax(0,1fr)]' : undefined}>
      <div className="flex min-w-0 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[20px] leading-6 font-normal tracking-[-0.5px]">{label}</h2>
          {!chart && action}
        </div>
        <p
          className="num mt-2 font-display leading-[1.1]"
          style={{ fontSize: 'var(--hero-size)', fontWeight: 'var(--hero-weight)', letterSpacing: 'var(--hero-tracking)' }}
        >
          {approxRateDate && (
            <span className="mr-1 align-top text-[0.4em] font-normal text-muted-foreground" title={`Converted at the ${formatDate(approxRateDate)} rate`} aria-label={`Approximate: converted at the ${formatDate(approxRateDate)} rate`}>
              ≈
            </span>
          )}
          {formatMoney(netWorth, ccy, { digits: 0 })}
        </p>
        {share !== undefined && <p className="num mt-1 text-sm text-muted-foreground">{formatPercent(share)} of net worth</p>}
        {deltas.length > 0 && (
          <div className="mt-4 max-w-full overflow-x-auto">
            <table className="num border-separate border-spacing-0" aria-label={deltaLabel}>
              <tbody>
                {deltas.map((d) => (
                  <DeltaRow key={d.label} netWorth={netWorth} latestDate={latestDate} {...d} ccy={ccy} showShare={share !== undefined} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {chart && (
        <div className="flex min-w-0 flex-col gap-2 lg:pt-1">
          {action && <div className="flex justify-end">{action}</div>}
          {chart}
        </div>
      )}
    </div>
  )
}
