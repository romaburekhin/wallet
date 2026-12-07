import { useEffect, useId, useRef, useState } from 'react'
import { GroupedNumberInput } from '@/components/ui/GroupedNumberInput'
import { groupedDecimal } from '@/lib/groupedInput'
import { compareDecimal, formatMoney } from '@/lib/money'
import { parseAmountInput } from '@/lib/expression'
import { cn } from '@/lib/utils'

/** The box of a clickable number in a table cell: the same height as a plain value, so a row never changes height. */
export const CELL_BUTTON = 'group/add num -mx-1.5 inline-block h-6 min-w-10 rounded-(--radius) px-1.5 py-0.5 align-middle leading-5 text-right hover:bg-muted'

/**
 * A money amount in a table cell: shown as plain grouped digits (no decimals, no currency sign: the column group names the
 * currency; the accessible name still carries it), blank when empty, edited in place. Enter or leaving the field saves,
 * Escape cancels. An empty text means "no value" (null). `onCommit` rejects to keep the field open with the error.
 */
export function EditableMoney({
  value,
  label,
  onCommit,
  emptyTitle = 'Click to enter a value',
  className,
}: {
  value: string | null
  /** Names the field for screen readers and titles, e.g. "Mar actual". */
  label: string
  onCommit: (next: string | null) => Promise<void>
  emptyTitle?: string
  className?: string
}) {
  const [text, setText] = useState<string | null>(null) // null = not editing
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const settled = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  /** Focus goes back to the cell after Escape and after Enter saved; a blur save leaves focus where the user went. */
  const refocus = useRef(false)
  const errorId = useId()

  useEffect(() => {
    if (text === null && refocus.current) {
      refocus.current = false
      button.current?.focus()
    }
  }, [text])

  function start() {
    settled.current = false
    setError(null)
    setText(value === null ? '' : groupedDecimal(value))
  }

  function cancel(returnFocus = false) {
    settled.current = true
    refocus.current = returnFocus
    setError(null)
    setText(null)
  }

  async function commit(viaKey = false) {
    if (text === null || settled.current || busy) return
    let next: string | null = null
    if (text.trim() !== '') {
      const parsed = parseAmountInput(text)
      if (!parsed.ok) return setError(parsed.error)
      if ((parsed.value.split('.')[1] ?? '').length > 4) return setError('At most 4 decimal places.')
      next = parsed.value
    }
    const sameValue = (next === null && value === null) || (next !== null && value !== null && compareDecimal(next, value) === 0)
    if (sameValue) return cancel(viaKey)
    setBusy(true)
    try {
      await onCommit(next)
      settled.current = true
      refocus.current = viaKey
      setError(null)
      setText(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  if (text === null) {
    return (
      <button
        type="button"
        ref={button}
        onClick={start}
        aria-label={`${label}, ${value === null ? 'empty' : formatMoney(value, 'RUB', { digits: 0 })}`}
        title={value === null ? emptyTitle : `Edit ${label}`}
        className={cn(CELL_BUTTON, className)}
      >
        {value === null ? (
          <>
            <span className="sr-only">no value</span>
            <span aria-hidden data-add-placeholder className="text-xs text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-visible/add:opacity-100">
              + add
            </span>
          </>
        ) : (
          <>
            {formatMoney(value, 'RUB', { digits: 0, symbol: false })}
          </>
        )}
      </button>
    )
  }
  return (
    <span className="flex flex-col items-end gap-0.5">
      <GroupedNumberInput
        autoFocus
        aria-label={label}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        title={error ?? undefined}
        value={text}
        readOnly={busy}
        onValueChange={(t) => {
          setError(null)
          setText(t)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit(true)
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            cancel(true)
          }
        }}
        onBlur={() => void commit()}
        className="num h-8 w-32 rounded-(--radius) border border-border bg-card px-2 text-right text-sm aria-invalid:border-negative"
      />
      {error && (
        <span id={errorId} className="max-w-40 text-xs text-negative">
          {error}
        </span>
      )}
    </span>
  )
}
