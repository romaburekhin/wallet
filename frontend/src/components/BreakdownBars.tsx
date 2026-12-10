import { compareDecimal, decimalSum, formatMoney, formatPercent, isNegative, percentOf } from '@/lib/money'
import { cn } from '@/lib/utils'

export interface BreakdownItem {
  key: string
  label: string
  /** Value in the display currency (decimal string): base currency unless the caller converted it. */
  value: string
  color: string
  /** Optional original-currency amount shown next to the label. */
  note?: string
  /** A negative asset bucket: shown red with a muted "overdrawn" tag, no bar, no percent. */
  overdrawn?: boolean
  /** Tooltip for the label (an asset's full name). */
  title?: string
}

/** A share of a positive row with one decimal; one below 0.05% reads "<0.1%" instead of "0.0%". */
function formatShare(pct: string): string {
  const text = formatPercent(pct)
  return text === '0.0%' ? '<0.1%' : text
}

/**
 * Horizontal share bars. Shares are computed from decimal strings (BigInt), not floats.
 * The denominator is the sum of the positive buckets; negative buckets show their amount only
 * (no percent, no bar), so shares of the positive buckets always add up to 100%.
 */
export function BreakdownBars({ items, selected, onSelect, ccy = 'RUB', whole, inline }: { items: BreakdownItem[]; selected?: string | null; onSelect?: (key: string) => void; ccy?: string; whole?: string; inline?: boolean }) {
  // `whole` is the denominator when `items` is only part of the list (the top rows of a long one).
  const denominator = whole ?? decimalSum(items.filter((i) => compareDecimal(i.value, '0') > 0).map((i) => i.value))
  return (
    <ul className="flex flex-col gap-(--gap)">
      {items.map((it) => {
        const positive = compareDecimal(it.value, '0') > 0
        const pct = positive ? percentOf(it.value, denominator) : undefined
        return (
          <li key={it.key}>
            <Row onSelect={onSelect && (() => onSelect(it.key))} pressed={onSelect ? selected === it.key : undefined}>
            {inline ? (
              <div className="grid grid-cols-[3rem_7.5rem_minmax(0,1fr)] items-center gap-3 text-sm">
                <span className="flex min-w-0 flex-col" title={it.title}>
                  <span className="truncate">{it.label}</span>
                  {it.note && <span className="num text-[11px] leading-[13px] text-muted-foreground">{it.note}</span>}
                  {it.overdrawn && <span className="text-[11px] leading-[13px] text-muted-foreground">overdrawn</span>}
                </span>
                <span className={cn('num text-right whitespace-nowrap', isNegative(it.value) && 'text-negative')}>{formatMoney(it.value, ccy, { digits: 0 })}</span>
                <span className="flex h-3.5 items-center" aria-hidden={!pct}>
                  {pct ? (
                    <>
                      <span className="h-full rounded-[3px]" style={{ width: `${Math.max(2, Math.min(100, Number(pct)))}%`, background: 'var(--bar-fill)' }} />
                      <span className="num ml-1.5 text-[11px] text-muted-foreground">{formatShare(pct)}</span>
                    </>
                  ) : null}
                </span>
              </div>
            ) : (
              <>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="flex min-w-0 items-center gap-2 truncate" title={it.title}>
                    <span className="size-2 shrink-0 rounded-full" style={{ background: it.color }} aria-hidden />
                    <span className="truncate">{it.label}</span>
                    {it.note && <span className="num ml-1 text-xs text-muted-foreground">{it.note}</span>}
                    {it.overdrawn && <span className="ml-1 text-xs text-muted-foreground">overdrawn</span>}
                  </span>
                  <span className={cn('num shrink-0', isNegative(it.value) && 'text-negative')}>
                    {formatMoney(it.value, ccy, { digits: 0 })}
                    {pct && <span className="ml-1.5 text-muted-foreground">({formatShare(pct)})</span>}
                  </span>
                </div>
                {pct && (
                  <div className="h-1.5 overflow-hidden rounded-[3px] bg-muted" aria-hidden>
                    <div
                      className="h-full rounded-[3px]"
                      style={{ width: `${Math.min(100, Number(pct))}%`, background: 'var(--bar-fill)' }} // geometry only
                    />
                  </div>
                )}
              </>
            )}
            </Row>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * The dashboard breakdown: asset bars, then (only when there are any) a divider and the liability rows, then the
 * net worth total. Assets and liabilities are separate lists so the shares of the assets add up to 100%.
 */
export function BreakdownSections({
  assets,
  liabilities,
  netWorth,
  selected,
  onSelect,
  ccy = 'RUB',
  totalLabel = 'Net worth',
  whole,
  footer,
  inline,
}: {
  assets: BreakdownItem[]
  liabilities: BreakdownItem[]
  netWorth: string
  selected?: string | null
  onSelect?: (key: string) => void
  ccy?: string
  /** Label of the total row (Invest mode: "Invest portfolio"). */
  totalLabel?: string
  /** Denominator of the shares when `assets` is only the top of the list. */
  whole?: string
  /** Shown right under the asset bars (the "Show all" toggle). */
  footer?: React.ReactNode
  /** One compact row per item (code, amount, bar with its share), used for the currency card. */
  inline?: boolean
}) {
  return (
    <div className="flex flex-col gap-(--gap)">
      <BreakdownBars items={assets} selected={selected} onSelect={onSelect} ccy={ccy} whole={whole} inline={inline} />
      {footer}
      {liabilities.length > 0 && (
        <>
          <hr className="border-border" />
          {!(liabilities.length === 1 && liabilities[0].label === 'Liabilities') && <p className="-mb-3 text-sm text-foreground">Liabilities</p>}
          <BreakdownBars items={liabilities} selected={selected} onSelect={onSelect} ccy={ccy} />
        </>
      )}
      <hr className="border-border" />
      <div className="flex items-baseline justify-between gap-3 text-sm font-semibold">
        <span>{totalLabel}</span>
        <span className="num">{formatMoney(netWorth, ccy, { digits: 0 })}</span>
      </div>
    </div>
  )
}

/** A plain row, or a button row when the breakdown can isolate a class on the chart. */
function Row({ children, onSelect, pressed }: { children: React.ReactNode; onSelect?: () => void; pressed?: boolean }) {
  if (!onSelect) return <div className="flex flex-col gap-1.5">{children}</div>
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onSelect}
      className={cn('-mx-2 flex w-[calc(100%+1rem)] flex-col gap-1.5 rounded-(--radius) px-2 py-1 text-left hover:bg-muted/60', pressed && 'bg-muted')}
    >
      {children}
    </button>
  )
}
