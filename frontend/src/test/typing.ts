import { act, fireEvent } from '@testing-library/react'

// Test helpers that edit an input the way a browser does: set the new text and caret, then fire an `input` event.
// (`fireEvent.change` leaves the caret wherever jsdom puts it.) The field only looks at the new text and the caret.
// Keys and pastes fire their own event first and the browser's edit happens only if nothing cancelled it.

const setValue = (el: HTMLInputElement, value: string) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)

/** Inserts `text` at the caret, replacing the selection: one keystroke, or a paste, drop or dictation of several characters. */
export function insertAtCaret(el: HTMLInputElement, text: string) {
  const start = el.selectionStart ?? el.value.length
  const end = el.selectionEnd ?? start
  setValue(el, el.value.slice(0, start) + text + el.value.slice(end))
  el.setSelectionRange(start + text.length, start + text.length)
  fireEvent.input(el)
}

/** Types `text` one key at a time at the caret. */
export function typeKeys(el: HTMLInputElement, text: string) {
  for (const ch of text) insertAtCaret(el, ch)
}

/** Selects everything, then types `text` one key at a time. */
export function typeOver(el: HTMLInputElement, text: string) {
  el.setSelectionRange(0, el.value.length)
  typeKeys(el, text)
}

/** Selects everything, then inserts `text` in one go (a drop, or autofill: no paste event). */
export function insertOver(el: HTMLInputElement, text: string) {
  el.setSelectionRange(0, el.value.length)
  insertAtCaret(el, text)
}

/**
 * One Backspace or Delete, like a browser: the keydown goes first and, only if nothing cancelled it, the browser deletes
 * (a selection, or one character).
 */
export function browserDelete(el: HTMLInputElement, key: 'Backspace' | 'Delete') {
  const allowed = fireEvent.keyDown(el, { key })
  if (!allowed) return
  const start = el.selectionStart ?? 0
  const end = el.selectionEnd ?? start
  const from = start === end ? (key === 'Backspace' ? Math.max(0, start - 1) : start) : start
  const to = start === end ? (key === 'Backspace' ? start : Math.min(el.value.length, start + 1)) : end
  setValue(el, el.value.slice(0, from) + el.value.slice(to))
  el.setSelectionRange(from, from)
  fireEvent.input(el)
}

/**
 * An input method composing `text` at the caret, like a real IME: compositionstart, input events with isComposing (the
 * text shows in the field while it is composed, one growing character at a time), then compositionend.
 * The field must leave the DOM alone until composition ends.
 */
export function compose(el: HTMLInputElement, text: string) {
  const start = el.selectionStart ?? el.value.length
  const end = el.selectionEnd ?? start
  const before = el.value.slice(0, start)
  const after = el.value.slice(end)
  fireEvent.compositionStart(el)
  for (let i = 1; i <= text.length; i++) {
    setValue(el, before + text.slice(0, i) + after)
    el.setSelectionRange(start + i, start + i)
    fireEvent.input(el, { isComposing: true })
  }
  fireEvent.compositionEnd(el)
}

/** Lets timers that were set with 0 ms run (the field finishes a composition after compositionend settles). */
export function tick(): Promise<void> {
  return act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

/** A paste: the paste event goes first and, only if nothing cancelled it, the browser inserts the text at the caret. */
export function pasteText(el: HTMLInputElement, text: string): boolean {
  const e = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { getData: () => string } }
  e.clipboardData = { getData: () => text }
  const allowed = el.dispatchEvent(e)
  if (allowed) insertAtCaret(el, text)
  return allowed
}
