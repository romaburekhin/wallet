import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { NumberField } from '@/components/ui/fields'
import { parsePlanForm, type PlanForm, type PlanParams } from '@/lib/plan'

/**
 * The four plan parameters as typed text: rate and tax in percent (the API stores fractions, lib/plan converts exactly).
 * `leading` renders extra fields in front (the year of a new plan).
 */
export function PlanParamsForm({
  initial,
  submitLabel,
  saving,
  serverError,
  requireChange,
  leading,
  validateExtra,
  resetKey = '',
  onSubmit,
}: {
  initial: PlanForm
  submitLabel: string
  saving: boolean
  serverError?: string | null
  /** Disable the button until something differs from `initial`. */
  requireChange?: boolean
  leading?: ReactNode
  /** A problem with the fields in `leading`, checked before the parameters. */
  validateExtra?: () => string | null
  /** A form-level message is dropped when this changes (the year typed in `leading`). */
  resetKey?: string
  onSubmit: (params: PlanParams) => void
}) {
  const [form, setForm] = useState<PlanForm>(initial)
  const [found, setProblem] = useState<{ message: string; key: string } | null>(null)
  const problem = found && found.key === resetKey ? found.message : null
  const dirty = (Object.keys(initial) as (keyof PlanForm)[]).some((k) => form[k] !== initial[k])
  const set = (key: keyof PlanForm) => (text: string) => {
    setProblem(null)
    setForm((f) => ({ ...f, [key]: text }))
  }
  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        const extra = validateExtra?.() ?? null
        if (extra) return setProblem({ message: extra, key: resetKey })
        const parsed = parsePlanForm(form)
        if (!parsed.ok) return setProblem({ message: parsed.error, key: resetKey })
        setProblem(null)
        onSubmit(parsed.params)
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {leading}
        <NumberField label="Start value (₽)" value={form.start} onValue={set('start')} />
        <NumberField label="Annual rate (%)" value={form.ratePercent} onValue={set('ratePercent')} />
        <NumberField label="Tax on interest (%)" value={form.taxPercent} onValue={set('taxPercent')} />
        <NumberField label="Monthly contribution (₽)" value={form.contribution} onValue={set('contribution')} />
      </div>
      {(problem ?? serverError) && (
        <p role="alert" className="text-sm text-negative">
          {problem ?? serverError}
        </p>
      )}
      <div>
        <Button type="submit" disabled={saving || (requireChange && !dirty)}>
          {saving ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  )
}
