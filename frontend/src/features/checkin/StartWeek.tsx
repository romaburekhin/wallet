import { useState } from 'react'
import { useCreateSnapshot } from '@/api/hooks'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, TextInput } from '@/components/ui/fields'
import { addDays, isIsoDate, localToday } from '@/lib/dates'
import { formatDate } from '@/lib/money'

/** Entry of the check-in when no draft exists: pick the week's date and create the draft. */
export function StartWeek({ latestFinalDate }: { latestFinalDate: string | undefined }) {
  const create = useCreateSnapshot()
  const [date, setDate] = useState(() => {
    // Today, but never a date the server would refuse: the day after the latest final snapshot at the earliest.
    const today = localToday()
    const earliest = latestFinalDate ? addDays(latestFinalDate, 1) : today
    return today > earliest ? today : earliest
  })
  const tooEarly = latestFinalDate !== undefined && isIsoDate(date) && date <= latestFinalDate
  const dateError = !isIsoDate(date)
    ? 'Pick a date.'
    : tooEarly
      ? `The date must be after the last final snapshot (${formatDate(latestFinalDate!)}).`
      : null

  return (
    <Card className="flex max-w-xl flex-col gap-5">
      <div>
        <h2 className="text-2xl">Start this week&apos;s check-in</h2>
        <p className="mt-1 text-muted-foreground">
          {latestFinalDate
            ? `The draft starts as a copy of ${formatDate(latestFinalDate)}. You then update rates and balances.`
            : 'There is no final snapshot yet, so the draft starts empty.'}
        </p>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!dateError) create.mutate({ date })
        }}
      >
        <Field label="Week date" hint="Defaults to today. Any date after the last final snapshot works." error={dateError}>
          {(a) => <TextInput {...a} type="date" min={latestFinalDate ? addDays(latestFinalDate, 1) : undefined} value={date} onChange={(e) => setDate(e.target.value)} className="num max-w-56" />}
        </Field>
        {create.isError && (
          <p role="alert" className="text-negative">
            {create.error.message}
          </p>
        )}
        <div>
          <Button type="submit" disabled={create.isPending || dateError !== null}>
            {create.isPending ? 'Starting…' : 'Start week'}
          </Button>
        </div>
      </form>
    </Card>
  )
}
