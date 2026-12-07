import { useRef, useState, type ReactNode } from 'react'
import { Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Text that edits in place. Click (or Enter on the focused text) opens an input: Enter saves, Escape cancels, leaving the
 * field saves too. `onSave` resolves to an error message (409, 422, a failed request) or null. On an error the input
 * stays open with what was typed and shows the message under it. Arrow keys and Tab are never intercepted, so the
 * surrounding grid keeps its keyboard navigation.
 */
export function EditableText({
  value,
  editLabel,
  inputLabel,
  emptyMessage,
  onSave,
  className,
  inputClassName,
  breakWords = true,
  truncate,
  errorAction,
  children,
}: {
  value: string
  /** Accessible name of the text that opens the editor, e.g. "Rename Debit card". */
  editLabel: string
  inputLabel: string
  emptyMessage: string
  onSave: (next: string) => Promise<string | null>
  className?: string
  inputClassName?: string
  /** Long unbroken words may split anywhere (names). Off for tickers: they wrap only at spaces and hyphens. */
  breakWords?: boolean
  /** One line cut with an ellipsis (the full text is in the tooltip) instead of wrapping. */
  truncate?: boolean
  /** Extra content under the error message (e.g. a way out of the error): gets the message and the text typed. */
  errorAction?: (message: string, typed: string) => ReactNode
  /** What to show when not editing (defaults to the value). */
  children?: ReactNode
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const skipBlur = useRef(false)
  const opener = useRef<HTMLButtonElement>(null)

  function open() {
    skipBlur.current = false
    setText(value)
    setError(null)
    setEditing(true)
  }

  function close(refocus: boolean) {
    skipBlur.current = true
    setEditing(false)
    setError(null)
    if (refocus) setTimeout(() => opener.current?.focus(), 0)
  }

  async function commit(refocus: boolean) {
    if (pending) return
    const next = text.trim()
    if (next === '') {
      setError(emptyMessage)
      return
    }
    if (next === value) {
      close(refocus)
      return
    }
    setPending(true)
    setError(null)
    const message = await onSave(next)
    setPending(false)
    if (message) setError(message)
    else close(refocus)
  }

  if (!editing) {
    return (
      <button
        ref={opener}
        type="button"
        aria-label={editLabel}
        title={`${value} (click to edit)`}
        onClick={open}
        className={cn('group/edit inline-flex max-w-full items-start gap-1 rounded-sm text-left hover:underline hover:decoration-dotted hover:underline-offset-4', className)}
      >
        <span className={cn('min-w-0', breakWords && 'break-words', truncate && 'truncate')}>{children ?? value}</span>
        <Pencil className="mt-0.5 size-3 shrink-0 opacity-0 group-hover/edit:opacity-60 group-focus-visible/edit:opacity-60" aria-hidden />
      </button>
    )
  }
  return (
    <span className="flex w-full flex-col gap-1">
      <input
        autoFocus
        aria-label={inputLabel}
        aria-invalid={error ? true : undefined}
        value={text}
        readOnly={pending}
        aria-busy={pending || undefined}
        autoComplete="off"
        spellCheck={false}
        className={cn('h-8 w-full min-w-0 rounded-(--radius) border border-primary/60 bg-card px-2 text-[inherit] font-normal', error && 'border-negative', inputClassName)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setText(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit(true)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close(true)
          }
        }}
        onBlur={() => {
          if (skipBlur.current) {
            skipBlur.current = false
            return
          }
          // A failed save keeps the editor open with its message; leaving it does not retry on its own.
          if (!error) void commit(false)
        }}
      />
      {error && (
        <span role="alert" className="text-xs font-normal text-negative">
          {error}
        </span>
      )}
      {error && errorAction?.(error, text.trim())}
    </span>
  )
}
