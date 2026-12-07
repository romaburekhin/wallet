import { useEffect, useRef, useState } from 'react'
import type { components } from '@/api/schema'
import { ApiError, useFxRates, usePutFxRates, useRefreshFxRates } from '@/api/hooks'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TextInput } from '@/components/ui/fields'
import { QueryState } from '@/components/page'
import { FX_SOURCE_LABEL } from '@/lib/labels'
import { compareDecimal, decimalAbs, decimalSub, formatNumber, isNegative, isZero, percentOf } from '@/lib/money'
import { pasteHasBreaks, parseField, plainDecimal } from '@/lib/numberInput'
import { cn } from '@/lib/utils'

type Rate = components['schemas']['FxRateRead']

interface Row {
  ccy: string
  rate: string | null
  source: Rate['source'] | null
}

/** This week's saved rate minus last week's, signed and coloured (up = the ruble got weaker), with the percent under it. */
function RateChange({ rate, previous }: { rate: string | null; previous: string | undefined }) {
  if (rate === null || !previous) return <span className="text-muted-foreground">—</span>
  const delta = decimalSub(rate, previous)
  const sign = isZero(delta) || isNegative(delta) ? '' : '+'
  // Four digits, then rounded to two for display: a tiny move reads +0.01%, not a truncated 0%.
  const percent = percentOf(delta, decimalAbs(previous), 4)
  const tone = isZero(delta) ? 'text-muted-foreground' : isNegative(delta) ? 'text-negative' : 'text-positive'
  return (
    <span className={cn('num whitespace-nowrap', tone)} data-testid="rate-change">
      {sign}
      {formatNumber(delta, 8)}
      <span className="block text-xs opacity-80">
        {isZero(percent) || isNegative(percent) ? '' : '+'}
        {formatNumber(percent, 2)}%
      </span>
    </span>
  )
}

/** The currencies used most come first; the rest follow A-Z. */
const CCY_FIRST = ['CNY', 'USD', 'EUR']
const ccyRank = (ccy: string) => (CCY_FIRST.includes(ccy) ? CCY_FIRST.indexOf(ccy) : CCY_FIRST.length)
const byCurrency = (a: Row, b: Row) => ccyRank(a.ccy) - ccyRank(b.ccy) || a.ccy.localeCompare(b.ccy)

const CBR_DOWN = "Couldn't reach the Central Bank; rates were left as they were."

function RatesTable({
  date,
  rows,
  previous,
  waiting,
  onNext,
  onBlockedChange,
  registerCommitAll,
  busy,
}: {
  date: string
  busy: boolean
  waiting: boolean
  rows: Row[]
  previous: Map<string, string>
  onNext: () => void
  onBlockedChange: (blocked: boolean, problem: boolean) => void
  registerCommitAll: (fn: (() => void) | null) => void
}) {
  const put = usePutFxRates()
  const refresh = useRefreshFxRates()
  const [refreshState, setRefreshState] = useState<{ phase: 'idle' | 'running' | 'done' | 'error'; message?: string }>({ phase: 'idle' })
  const [texts, setTexts] = useState<Record<string, string>>({})
  const [errors, setErrorsState] = useState<Record<string, string>>({})
  const errorsRef = useRef<Record<string, string>>({})
  const [saving, setSaving] = useState(0)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const textsRef = useRef(texts)
  const sent = useRef(new Map<string, string>()) // last value sent per currency
  const inFlight = useRef(new Map<string, number>()) // saves queued or running per currency
  const pasteErrors = useRef(new Set<string>()) // errors that came from a rejected paste, not from a save

  const setTextsBoth = (v: Record<string, string>) => {
    textsRef.current = v
    setTexts(v)
  }

  /** Sets or (with null) clears the error of one currency; the ref is readable right after an await. */
  const setErr = (ccy: string, message: string | null, fromPaste = false) => {
    const { [ccy]: _gone, ...rest } = errorsRef.current
    void _gone
    if (fromPaste) pasteErrors.current.add(ccy)
    else pasteErrors.current.delete(ccy)
    errorsRef.current = message === null ? rest : { ...rest, [ccy]: message }
    setErrorsState(errorsRef.current)
  }

  const missing = rows.filter((r) => r.rate === null && (textsRef.current[r.ccy] ?? '').trim() === '')
  const unsaved = Object.keys(texts).length > 0 || saving > 0
  const blocked = unsaved || Object.keys(errors).length > 0
  const problem = Object.keys(errors).length > 0
  // Lets the page commit a rate that was typed but never left (browser Back with focus still in the field).
  useEffect(() => {
    registerCommitAll(() => rows.forEach(commit))
    return () => registerCommitAll(null)
  })
  useEffect(() => {
    onBlockedChange(blocked, problem)
  }, [blocked, problem, onBlockedChange])
  useEffect(() => () => onBlockedChange(false, false), [onBlockedChange])

  function commit(row: Row) {
    const text = textsRef.current[row.ccy]
    if (text === undefined) {
      // Nothing typed (e.g. a rejected paste): the field shows its last valid value.
      // Only a rejected paste clears on blur; a save error must stay until the rate is fixed.
      if (errorsRef.current[row.ccy] && pasteErrors.current.has(row.ccy)) setErr(row.ccy, null)
      return
    }
    const parsed = parseField('rate', text)
    if (!parsed.ok) {
      setErr(row.ccy, parsed.error)
      return
    }
    const baseline = sent.current.get(row.ccy) ?? row.rate
    if (baseline !== null && compareDecimal(parsed.value, baseline) === 0) {
      // While a save for this currency is in flight the typed text must stay: the success handler clears it,
      // and if the save fails the user still has what they typed.
      if (!inFlight.current.get(row.ccy)) {
        const { [row.ccy]: _gone, ...rest } = textsRef.current
        void _gone
        setTextsBoth(rest)
      }
      return
    }
    sent.current.set(row.ccy, parsed.value)
    inFlight.current.set(row.ccy, (inFlight.current.get(row.ccy) ?? 0) + 1)
    setSaving((n) => n + 1)
    const value = parsed.value
    chain.current = chain.current
      .then(() => put.mutateAsync({ date, rates: [{ ccy: row.ccy, rate_to_base: value }] }))
      .then(
        () => {
          // Once saved, the server rate is the baseline again (a refresh may change it later).
          if (sent.current.get(row.ccy) === value) sent.current.delete(row.ccy)
          // Forget the typed text only if it is still what we saved.
          if (textsRef.current[row.ccy] === text) {
            const { [row.ccy]: _gone, ...rest } = textsRef.current
            void _gone
            setTextsBoth(rest)
          }
          setErr(row.ccy, null)
        },
        (err: unknown) => {
          sent.current.delete(row.ccy)
          setErr(row.ccy, err instanceof Error ? err.message : 'Could not save this rate.')
        },
      )
      .finally(() => {
        const left = (inFlight.current.get(row.ccy) ?? 1) - 1
        if (left > 0) inFlight.current.set(row.ccy, left)
        else inFlight.current.delete(row.ccy)
        setSaving((n) => n - 1)
      })
  }

  /** Replaces the rates with the CBR's. Runs after any rate save in the chain; disabled while a rate is typed or saving. */
  function refreshFromCbr() {
    setRefreshState({ phase: 'running' })
    chain.current = chain.current
      .then(() => refresh.mutateAsync(date))
      .then(
        () => {
          sent.current.clear() // the CBR rates are the baseline now
          setRefreshState({ phase: 'done' })
        },
        (err: unknown) =>
          setRefreshState({
            phase: 'error',
            message:
              err instanceof ApiError && err.status === 502
                ? `${CBR_DOWN}${typeof err.detail === 'string' ? ` Server said: ${err.detail}` : ''}`
                : err instanceof Error
                  ? err.message
                  : 'Could not refresh the rates.',
          }),
      )
  }

  // Continue right after typing needs no second click: the field's blur has already queued the save, and this
  // waits for it. Read from refs because state has not re-rendered yet when the chain resolves.
  async function proceed() {
    await chain.current
    if (Object.keys(errorsRef.current).length === 0 && Object.keys(textsRef.current).length === 0) {
      // The parent's guard reads its own ref, which only follows after a re-render: release it now.
      onBlockedChange(false, false)
      onNext()
    }
  }

  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 tabIndex={-1} data-step-heading className="text-2xl focus:outline-none">
          Exchange rates
        </h2>
        <p className="text-muted-foreground">
          Units of RUB per one unit of the currency. Each rate saves when you leave its field.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          onClick={refreshFromCbr}
          disabled={waiting || busy || unsaved || refreshState.phase === 'running'}
          title={unsaved ? 'Finish the rates you are typing first' : undefined}
        >
          {refreshState.phase === 'running' ? 'Refreshing…' : 'Refresh from CBR'}
        </Button>
        {refreshState.phase === 'done' && (
          <span role="status" className="text-sm text-muted-foreground">
            Rates updated from the Central Bank. You can still edit them.
          </span>
        )}
        {refreshState.phase === 'error' && (
          <p role="alert" className="text-sm text-negative">
            {refreshState.message}
          </p>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-(--radius) border border-dashed border-border p-4 text-muted-foreground">
          No foreign currencies are in use, so there are no rates to enter.
        </p>
      ) : (
        <table className="w-full max-w-2xl text-sm">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-2 font-medium">Currency</th>
              <th className="py-2 text-right font-medium">Last week</th>
              <th className="w-56 py-2 pl-4 text-right font-medium">This week</th>
              <th className="py-2 pl-4 text-right font-medium">Change</th>
              <th className="py-2 pl-4 font-medium">Source</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => {
              const prev = previous.get(r.ccy)
              return (
                <tr key={r.ccy}>
                  <td className="py-2 font-medium">{r.ccy}</td>
                  <td className="num py-2 text-right text-muted-foreground">{prev ? formatNumber(prev, 8) : '—'}</td>
                  <td className="py-2 pl-4">
                    <TextInput
                      aria-label={`${r.ccy} rate`}
                      aria-invalid={errors[r.ccy] ? true : undefined}
                      inputMode="decimal"
                      readOnly={busy}
                      aria-busy={busy || undefined}
                      autoComplete="off"
                      placeholder={r.rate === null ? 'Required' : undefined}
                      className={cn('num text-right', errors[r.ccy] && 'border-negative')}
                      value={texts[r.ccy] ?? (r.rate === null ? '' : plainDecimal(r.rate))}
                      onChange={(e) => {
                        setTextsBoth({ ...textsRef.current, [r.ccy]: e.target.value })
                        setErr(r.ccy, null)
                      }}
                      onPaste={(e) => {
                        if (pasteHasBreaks(e.clipboardData.getData('text'))) {
                          e.preventDefault()
                          setErr(r.ccy, 'The pasted text has line breaks or tabs. Paste a single number.', true)
                        }
                      }}
                      onBlur={() => commit(r)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                      }}
                    />
                    {errors[r.ccy] && (
                      <p role="alert" className="mt-1 text-xs text-negative">
                        {errors[r.ccy]}
                      </p>
                    )}
                  </td>
                  <td className="py-2 pl-4 text-right">
                    <RateChange rate={r.rate} previous={prev} />
                  </td>
                  <td className="py-2 pl-4">
                    {r.source ? <Badge variant={r.source === 'cbr' ? 'primary' : 'outline'}>{FX_SOURCE_LABEL[r.source]}</Badge> : <span className="text-muted-foreground">missing</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void proceed()} disabled={missing.length > 0 || waiting || busy}>
          Continue
        </Button>
        <span role="status" className="text-sm text-muted-foreground">
          {missing.length > 0
            ? `Enter a rate for ${missing.map((m) => m.ccy).join(', ')} to continue.`
            : saving > 0
              ? 'Saving…'
              : Object.keys(errors).length > 0
                ? 'Fix the highlighted rates to continue.'
                : unsaved
                  ? 'Unsaved rates'
                  : ''}
        </span>
      </div>
    </Card>
  )
}

export function RatesStep({
  date,
  previousDate,
  usedCurrencies,
  onNext,
  onBlockedChange,
  registerCommitAll,
  busy = false,
}: {
  date: string
  /** The date is being changed: the rates are read-only until it is done. */
  busy?: boolean
  previousDate: string | undefined
  /** Currencies of the active positions; each needs a rate for this date. */
  usedCurrencies: string[] | undefined
  onNext: () => void
  onBlockedChange: (blocked: boolean, problem: boolean) => void
  registerCommitAll: (fn: (() => void) | null) => void
}) {
  const rates = useFxRates(date)
  const prev = useFxRates(previousDate)
  const previous = new Map((prev.data ?? []).map((r) => [r.ccy, r.rate_to_base]))
  return (
    <QueryState query={rates} what="the rates">
      {(list) => {
        const have = new Set(list.map((r) => r.ccy))
        const extra = (usedCurrencies ?? []).filter((c) => c !== 'RUB' && !have.has(c)).sort()
        const rows: Row[] = [
          ...list.map((r) => ({ ccy: r.ccy, rate: r.rate_to_base, source: r.source })),
          ...extra.map((ccy) => ({ ccy, rate: null, source: null })),
        ].sort(byCurrency)
        return <RatesTable date={date} busy={busy} waiting={usedCurrencies === undefined} rows={rows} previous={previous} onNext={onNext} onBlockedChange={onBlockedChange} registerCommitAll={registerCommitAll} />
      }}
    </QueryState>
  )
}
