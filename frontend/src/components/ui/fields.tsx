import { useId, useState, type ComponentProps, type ReactNode } from 'react'
import { parseDecimalInput } from '@/lib/numberInput'
import { cn } from '@/lib/utils'
import { GroupedNumberInput } from './GroupedNumberInput'

export const controlClass =
  'h-10 w-full rounded-(--radius) border border-border bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-60 aria-invalid:border-negative'

/** `controlClass` for a dropdown: our own arrow, with room for it. */
export const selectClass = `${controlClass} select-arrow pr-8`

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string
  hint?: string
  error?: string | null
  children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby': string | undefined }) => ReactNode
  className?: string
}) {
  const id = useId()
  const noteId = `${id}-note`
  return (
    <div className={cn('flex flex-col gap-1.5 text-sm', className)}>
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children({ id, 'aria-invalid': Boolean(error), 'aria-describedby': error || hint ? noteId : undefined })}
      {(error || hint) && (
        <p id={noteId} role={error ? 'alert' : undefined} className={cn('text-xs', error ? 'text-negative' : 'text-muted-foreground')}>
          {error ?? hint}
        </p>
      )}
    </div>
  )
}

export function TextInput({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(controlClass, className)} {...props} />
}

export function SelectInput({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn(selectClass, className)} {...props} />
}

/**
 * A labelled money/number field. The text is free-form; `onValue` receives the normalised decimal string
 * (or null when empty/invalid) and the inline error is shown on blur.
 */
export function NumberField({
  label,
  value,
  onValue,
  hint,
  allowEmpty,
  forceError,
  error: externalError,
}: {
  label: string
  value: string
  onValue: (text: string, parsed: string | null) => void
  hint?: string
  allowEmpty?: boolean
  forceError?: boolean
  /** A message from the caller's own check (a range, a rule of the form); shown instead of the parse error. */
  error?: string | null
}) {
  const [touched, setTouched] = useState(false)
  const [pasteError, setPasteError] = useState<string | null>(null)
  const parsed = parseDecimalInput(value)
  const blank = value.trim() === ''
  const error = externalError ?? pasteError ?? (!parsed.ok && !(blank && allowEmpty) && (touched || forceError) ? parsed.error : null)
  return (
    <Field label={label} hint={hint} error={error}>
      {(a) => (
        <GroupedNumberInput
          {...a}
          className={cn(controlClass, 'num')}
          value={value}
          onValueChange={(text) => {
            setPasteError(null)
            const p = parseDecimalInput(text)
            onValue(text, p.ok ? p.value : null)
          }}
          // The rejected text goes into the field (as on main, where the tab stayed in the text), so the form's own parse check blocks submit.
          onPasteReject={(message, rejected) => {
            setPasteError(message)
            onValue(rejected, null)
          }}
          onBlur={() => setTouched(true)}
        />
      )}
    </Field>
  )
}
