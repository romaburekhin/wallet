import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { controlClass, selectClass } from '@/components/ui/fields'
import { cn } from '@/lib/utils'

const ADD_NEW = '__add_new_bank__'
const RENAME = '__rename_bank__'

/** Small dialog: the current bank name (read-only) and the new one. The server's 404 and 409 messages show inline. */
function RenameBankDialog({ from, banks, onRename, onClose }: { from: string; banks: string[]; onRename: (from: string, to: string) => Promise<string | null>; onClose: () => void }) {
  const [to, setTo] = useState(from)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  // A name that matches another known bank in another letter case reuses that bank's spelling (a merge), like "Add new bank".
  const typed = to.trim()
  const next = banks.find((b) => b !== from && b.toLowerCase() === typed.toLowerCase()) ?? typed

  async function save() {
    if (pending || !next || next === from) return
    setPending(true)
    setError(null)
    const message = await onRename(from, next)
    setPending(false)
    if (message) setError(message)
    else onClose()
  }

  return (
    <Dialog
      open
      title="Rename bank"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={pending || !next || next === from}>
            {pending ? 'Renaming…' : 'Rename'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">From</span>
          <input className={controlClass} value={from} readOnly aria-label="Current bank name" />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">To</span>
          <input
            data-autofocus
            className={controlClass}
            value={to}
            autoComplete="off"
            aria-label="New bank name"
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setTo(e.target.value)
              setError(null)
            }}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
        {error && (
          <p role="alert" className="text-negative">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  )
}

/**
 * Bank dropdown: None, the known banks, and "Add new bank..." which swaps the dropdown for an inline text field.
 * `onChange(null)` clears the bank. Nothing is saved until the new name is confirmed (Enter or the check button).
 */
export function BankSelect({
  value,
  banks,
  onChange,
  label,
  id,
  disabled,
  compact,
  onRename,
}: {
  value: string | null
  banks: string[]
  onChange: (bank: string | null) => void
  label: string
  id?: string
  disabled?: boolean
  compact?: boolean
  /** Offers "Rename bank…" for the current bank. Resolves to an error message (shown in the dialog) or null. */
  onRename?: (from: string, to: string) => Promise<string | null>
}) {
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [text, setText] = useState('')
  const size = compact ? 'h-9 w-full max-w-36 min-w-0 px-1.5 text-xs' : ''
  const options = value && !banks.includes(value) ? [...banks, value].sort((a, b) => a.localeCompare(b)) : banks

  function stop() {
    setAdding(false)
    setText('')
  }

  function confirm() {
    const name = text.trim()
    stop()
    if (!name) return
    // A bank that exists in another letter case reuses the known spelling.
    const chosen = options.find((b) => b.toLowerCase() === name.toLowerCase()) ?? name
    if (chosen !== value) onChange(chosen)
  }

  if (adding) {
    return (
      <span className="flex items-center gap-1">
        <input
          autoFocus
          aria-label={`${label}: new bank name`}
          className={cn(controlClass, size, !compact && 'min-w-28')}
          value={text}
          autoComplete="off"
          placeholder="Bank name"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              confirm()
            } else if (e.key === 'Escape') {
              e.stopPropagation()
              stop()
            }
          }}
        />
        <button type="button" aria-label="Save new bank" className="grid size-8 shrink-0 place-items-center rounded-(--radius) hover:bg-muted" onClick={confirm}>
          <Check className="size-4" aria-hidden />
        </button>
        <button type="button" aria-label="Cancel new bank" className="grid size-8 shrink-0 place-items-center rounded-(--radius) hover:bg-muted" onClick={stop}>
          <X className="size-4" aria-hidden />
        </button>
      </span>
    )
  }

  return (
    <>
      <select
        id={id}
        aria-label={id ? undefined : label}
        title={value ?? undefined}
        disabled={disabled}
        className={cn(selectClass, size, compact && 'pr-4.5 [--select-arrow-gap:0.4375rem]')}
        value={value ?? ''}
        onChange={(e) => {
          const v = e.target.value
          if (v === ADD_NEW) setAdding(true)
          else if (v === RENAME) setRenaming(true)
          else onChange(v === '' ? null : v)
        }}
      >
        <option value="">None</option>
        {options.map((b) => (
          <option key={b} value={b}>
            {b}
          </option>
        ))}
        <option value={ADD_NEW}>Add new bank…</option>
        {onRename && value && <option value={RENAME}>Rename bank…</option>}
      </select>
      {renaming && value && onRename && <RenameBankDialog from={value} banks={options} onRename={onRename} onClose={() => setRenaming(false)} />}
    </>
  )
}
