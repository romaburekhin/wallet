import { useEffect, useRef, type ClipboardEvent, type ComponentProps, type KeyboardEvent } from 'react'
import { deleteAroundSpace, regroup, regroupDecision } from '@/lib/groupedInput'
import { isFormula } from '@/lib/expression'
import { pasteHasBreaks } from '@/lib/numberInput'

type Props = Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'> & {
  /** The text shown, with spaces grouping its leading digits ("10 000 000"). Parse it with `parseDecimalInput` / `parseField`. */
  value: string
  /** Called with the text after every edit (regrouped when the spaces in it are the field's own). */
  onValueChange: (text: string) => void
  /** Called when the pasted text holds line breaks or tabs; that paste is cancelled. `text` is what was offered, line breaks and tabs shown as "?". */
  onPasteReject?: (message: string, text: string) => void
}

/**
 * A text input for amounts and quantities that groups the leading digits with spaces while the user types and keeps the
 * caret where they expect. It changes nothing else: "," and "." stay as typed, and the commit-time parser decides what
 * the text means (see lib/groupedInput.ts). Whatever the browser does (typing, paste, drop, undo) is used as it is,
 * then regrouped, unless a space in the text may be the user's own: then the text is left exactly as it is.
 * While an input method is composing, the text and caret are not touched at all (rewriting them breaks the composition
 * and the committed text gets inserted twice); the composed text is handled like an insert once composition ends.
 */
export function GroupedNumberInput({ value, onValueChange, onPasteReject, onKeyDown, onPaste, onBlur, onCompositionStart, onCompositionEnd, ...rest }: Props) {
  /** How many separators the user put in this text that are still there (see `regroupDecision`). */
  const userSeparators = useRef(0)
  const composing = useRef(false)
  /** The text before a composition began; the composed text is compared with it. Null when no composition is waiting. */
  const composedFrom = useRef<string | null>(null)
  const finish = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(finish.current), [])

  function apply(el: HTMLInputElement, prev: string, raw: string, caret: number) {
    // A formula ("=500+25") is left exactly as typed: grouping would mangle it, and the evaluator reads the spaces itself.
    if (isFormula(raw)) {
      userSeparators.current = 0
      if (raw !== value) onValueChange(raw)
      return
    }
    if (isFormula(prev)) {
      // The "=" was just deleted: every space left was typed by the user (formulas are never grouped), so the parser must
      // see it as it is ("=1234 56" becomes "1234 56", which stays misplaced, not "123 456").
      const spaces = (raw.match(/[ \u00a0\u202f\u2009']/g) ?? []).length
      if (spaces > 0) {
        userSeparators.current = spaces
        if (raw !== value) onValueChange(raw)
        return
      }
    }
    // Spaces the user may have typed or pasted are theirs: the text goes through unchanged and the parser decides.
    const decision = regroupDecision(prev, raw, userSeparators.current)
    userSeparators.current = decision.userSeparators
    if (!decision.regroup) {
      if (raw !== value) onValueChange(raw)
      return
    }
    const next = regroup(raw, caret)
    if (next.text !== raw) {
      el.value = next.text // an untouched DOM value keeps the browser's undo history and IME state
      el.setSelectionRange(next.caret, next.caret)
    }
    if (next.text !== value) onValueChange(next.text)
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(e)
    if (e.defaultPrevented || (e.key !== 'Backspace' && e.key !== 'Delete')) return
    if (e.altKey || e.metaKey || e.ctrlKey) return // word and line deletes are the browser's
    if (composing.current || e.nativeEvent.isComposing) return
    const el = e.currentTarget
    if (userSeparators.current > 0) return // a space in this text may be the user's own
    const edit = deleteAroundSpace(el.value, el.selectionStart ?? 0, el.selectionEnd ?? 0, e.key)
    if (!edit) return
    e.preventDefault()
    el.value = edit.raw // the browser's own delete is cancelled, so this edit is ours to put in the DOM
    el.setSelectionRange(edit.caret, edit.caret)
    apply(el, value, edit.raw, edit.caret)
  }

  function handlePaste(e: ClipboardEvent<HTMLInputElement>) {
    onPaste?.(e)
    if (e.defaultPrevented) return
    const text = e.clipboardData.getData('text')
    if (pasteHasBreaks(text)) {
      e.preventDefault()
      onPasteReject?.('The pasted text has line breaks or tabs. Paste a single number.', text.replace(/[\t\n\r\v\f\u2028\u2029]/g, '?'))
    }
  }

  return (
    <input
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      {...rest}
      type="text"
      value={value}
      onChange={(e) => {
        const el = e.currentTarget
        if (composing.current || (e.nativeEvent as InputEvent).isComposing) {
          onValueChange(el.value) // hands off the DOM while an input method composes
          return
        }
        clearTimeout(finish.current)
        const prev = composedFrom.current ?? value // right after a composition: compare with the text before it
        composedFrom.current = null
        apply(el, prev, el.value, el.selectionStart ?? el.value.length)
      }}
      onCompositionStart={(e) => {
        composing.current = true
        clearTimeout(finish.current)
        composedFrom.current = composedFrom.current ?? value
        onCompositionStart?.(e)
      }}
      onCompositionEnd={(e) => {
        composing.current = false
        onCompositionEnd?.(e)
        // Browsers differ on whether the committed text arrives before or after this event, so the DOM is left alone here.
        // If no further input event comes, the composed text is regrouped once everything has settled.
        const el = e.currentTarget
        clearTimeout(finish.current)
        finish.current = setTimeout(() => {
          const from = composedFrom.current
          composedFrom.current = null
          if (from !== null) apply(el, from, el.value, el.selectionStart ?? el.value.length)
        }, 0)
      }}
      onBlur={(e) => {
        userSeparators.current = 0
        onBlur?.(e)
      }}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
    />
  )
}
