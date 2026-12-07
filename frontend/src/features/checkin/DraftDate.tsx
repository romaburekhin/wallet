import { useState } from 'react'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TextInput } from '@/components/ui/fields'
import { addDays, isIsoDate } from '@/lib/dates'
import { formatDate } from '@/lib/money'

/**
 * The check-in's date with a "Change date" control. `onSave` resolves to an error message (409 and the like) or null.
 * Not offered when `canChange` is false (a reopened week keeps its date).
 */
export function DraftDate({
  date,
  latestFinalDate,
  canChange,
  onSave,
}: {
  date: string
  latestFinalDate: string | undefined
  canChange: boolean
  onSave: (date: string) => Promise<string | null>
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(date)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const invalid = !isIsoDate(value)
    ? 'Pick a date.'
    : latestFinalDate !== undefined && value <= latestFinalDate
      ? `The date must be after the last final snapshot (${formatDate(latestFinalDate)}).`
      : null

  function open() {
    setValue(date)
    setError(null)
    setEditing(true)
  }

  async function save() {
    if (invalid) return
    if (value === date) {
      setEditing(false)
      return
    }
    setPending(true)
    setError(null)
    const message = await onSave(value)
    setPending(false)
    if (message) setError(message)
    else setEditing(false)
  }

  if (!editing) {
    return (
      <div className="flex items-center gap-3">
        <span className="text-xl font-semibold">Week of {formatDate(date)}</span>
        {canChange && (
          <Button variant="ghost" size="sm" onClick={open}>
            <Pencil className="size-3.5" aria-hidden />
            Change date
          </Button>
        )}
      </div>
    )
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !pending) setEditing(false)
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <TextInput
          autoFocus
          type="date"
          aria-label="Check-in date"
          aria-invalid={Boolean(invalid || error)}
          min={latestFinalDate ? addDays(latestFinalDate, 1) : undefined}
          value={value}
          readOnly={pending}
          aria-busy={pending || undefined}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          className="num h-9 w-44"
        />
        <Button type="submit" size="sm" disabled={pending || invalid !== null}>
          {pending ? 'Saving…' : 'Save date'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
      {(error ?? invalid) && (
        <p role="alert" className="text-sm text-negative">
          {error ?? invalid}
        </p>
      )}
      <p className="text-xs text-muted-foreground">Rates for the new date are fetched or copied, and balances are revalued at them.</p>
    </form>
  )
}
