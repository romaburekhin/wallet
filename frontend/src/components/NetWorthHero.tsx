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
}

/** One grid row: label, signed amount, percent, baseline date. Delta and percent are exact decimal math on the API strings. */
function DeltaRow({ netWorth, previous, label, date, latestDate, ccy, shareChange, showShare }: Delta & { netWorth: string; latestDate: string; ccy: string; showShare: boolean }) {
  if (previous === undefined || date === undefined) {
    return (
      <tr>
        <th scope="row" className="py-0.5 pr-3 text-left text-base font-normal text-muted-foreground">
          {label}
        </th>
        <td className="py-0.5 text-right text-base font-medium text-muted-foreground">—</td>
        <td />
        <td />
        {showShare && <td className="py-0.5 pl-3 text-right text-sm text-muted-foreground">—</td>}
      </tr>
    )
  }
  const delta = decimalSub(netWorth, previous)
  // Percent change divides by |previous| so the sign follows the delta; hidden when previous is zero.
  const pct = !isZero(previous) ? percentOf(delta, decimalAbs(previous)) : undefined
  const flat = isFlat(delta)
  const down = isNegative(delta)
  const tone = flat ? 'text-muted-foreground' : down ? 'text-negative' : 'text-positive'
  return (
    <tr>
      <th scope="row" className="py-0.5 pr-3 text-left text-base font-normal text-muted-foreground">
        {label}
      </th>
      <td className={cn('py-0.5 text-right text-base font-medium whitespace-nowrap', tone)}>
        {!flat && <span aria-hidden>{down ? '▼' : '▲'} </span>}
        {flat ? 'No change' : formatMoney(delta, ccy, { digits: 0, signed: true })}
      </td>
      <td className={cn('py-0.5 pl-3 text-right text-sm whitespace-nowrap', tone)}>{!flat && pct ? formatPercent(pct, true) : null}</td>
      <td className="py-0.5 pl-3 text-left text-sm whitespace-nowrap text-muted-foreground">
        since {formatMonthDay(date, date.slice(0, 4) !== latestDate.slice(0, 4))}
      </td>
      {showShare && (
        <td className={cn('py-0.5 pl-3 text-right text-sm whitespace-nowrap', shareChange === undefined || isFlatPoints(shareChange) ? 'text-muted-foreground' : isNegative(shareChange) ? 'text-negative' : 'text-positive')}>
          {shareChange === undefined ? '—' : formatPoints(shareChange)}
        </td>
      )}
    </tr>
  )
}

/** The big number with its week, month and year-to-date changes beside it (wrapping under it on a narrow screen). */
export function NetWorthHero({ share, netWorth, latestDate, deltas = [], label = 'Net worth', deltaLabel = 'Net worth change', ccy = 'RUB', approxRateDate, action }: Props) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-base text-muted-foreground">{label}</p>
        {action}
      </div>
      <div className="flex flex-wrap items-center justify-start gap-x-6 gap-y-4">
        <div className="flex flex-col gap-2">
        <p
          className="num font-display leading-none"
          style={{ fontSize: 'var(--hero-size)', fontWeight: 'var(--hero-weight)', letterSpacing: 'var(--hero-tracking)' }}
        >
          {approxRateDate && (
            <span className="mr-1 align-top text-[0.4em] font-normal text-muted-foreground" title={`Converted at the ${formatDate(approxRateDate)} rate`} aria-label={`Approximate: converted at the ${formatDate(approxRateDate)} rate`}>
              ≈
            </span>
          )}
          {formatMoney(netWorth, ccy, { digits: 0 })}
        </p>
        {share !== undefined && <p className="num text-base text-muted-foreground">{formatPercent(share)} of net worth</p>}
        </div>
        {deltas.length > 0 && (
          <div className="max-w-full overflow-x-auto">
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
    </div>
  )
}
