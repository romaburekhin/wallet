// Live digit grouping while typing: "10000000" shows as "10 000 000".
//
// Rule: the field only ever inserts or removes plain spaces in the LEADING RUN of digits (the digits before the first
// "," or ".", after an optional "-"). Everything the user typed (digits, "," ".", "-", letters) is left exactly as typed,
// and nothing after the first separator is touched. The text is parsed at commit by `parseDecimalInput`, which reads
// spaces as thousands separators ("1 234,56", "10 000 000"), accepts "1,000,000" and "1,234.567", and reports "1,000"
// as ambiguous. So grouping never changes the number, and what the parser says about the typed text stays true.
// Spaces the user typed or pasted are never touched (see `regroupDecision`): the parser sees them exactly as entered.
// All of this is string work: numbers never go through floats.

import { plainDecimal } from './numberInput'

/** Sign, digits and spaces at the start of the text: the only region the field ever regroups. */
const LEADING = /^[-+\u2212]?[\d ]*/
/** The characters `parseDecimalInput` reads as thousands separators. A user who types one means it. */
const SEPARATOR = /[ \u00a0\u202f\u2009']/

function groupRun(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+$)/g, ' ')
}

/** "1234567.5" -> "1 234 567.5", "-1234" -> "-1 234", "1,000,000" -> "1,000,000". Spaces already in the text are redone. */
export function groupLeading(text: string): string {
  const lead = LEADING.exec(text)![0]
  const sign = /^[-+\u2212]/.test(lead) ? lead[0] : ''
  return sign + groupRun(lead.slice(sign.length).replace(/ /g, '')) + text.slice(lead.length)
}

/** True when the text is exactly what the field itself would show: every space in it is one the field put there. */
export function isCanonical(text: string): boolean {
  return groupLeading(text) === text
}

/** What an edit removed and inserted, found from the common prefix and suffix of the old and new text. */
export function editSegments(prev: string, raw: string): { removed: string; inserted: string } {
  let pre = 0
  while (pre < prev.length && pre < raw.length && prev[pre] === raw[pre]) pre++
  let suf = 0
  while (suf < prev.length - pre && suf < raw.length - pre && prev[prev.length - 1 - suf] === raw[raw.length - 1 - suf]) suf++
  return { removed: prev.slice(pre, prev.length - suf), inserted: raw.slice(pre, raw.length - suf) }
}

/** What an edit inserted ("" for a pure deletion). */
export function insertedSegment(prev: string, raw: string): string {
  return editSegments(prev, raw).inserted
}

const countSeparators = (text: string) => (text.match(/[ \u00a0\u202f\u2009']/g) ?? []).length

/**
 * Whether the field may regroup after an edit, and how many separators in the text are the user's own.
 * It must not regroup while a space (or other group separator) in the text could be the user's: the parser must see exactly
 * what the user entered, so "1234 56" and "5 000 00" stay misplaced and are rejected, as on main.
 * `userSeparators` counts the separators the user put in this text (typed, pasted or composed) that are still there. An
 * edit adds the ones it inserted and takes away the ones it removed, so deleting your own space hands the text back to
 * the field's grouping. While the count is above zero the text is the user's, even if it happens to look like the field's
 * own grouping ("12 345" typed by hand is not "12345"). With no separators in the text there is nothing to erase.
 */
export function regroupDecision(prev: string, raw: string, userSeparators: number): { regroup: boolean; userSeparators: number } {
  if (!SEPARATOR.test(raw)) return { regroup: true, userSeparators: 0 }
  const { removed, inserted } = editSegments(prev, raw)
  // With no user separators in the old text, any it lost were the field's own and do not cancel ones the edit inserted.
  const kept = userSeparators > 0 ? Math.max(0, userSeparators - countSeparators(removed)) : 0
  const count = kept + countSeparators(inserted)
  // With none of the user's separators left, the spaces are the field's if the old text was its own output or the user's
  // separators were what made it differ from it.
  const mine = count === 0 && (userSeparators > 0 || isCanonical(prev))
  return { regroup: mine, userSeparators: count }
}

/** An API decimal as the text of a grouped field: no trailing zeros, leading digits grouped. */
export function groupedDecimal(value: string): string {
  return groupLeading(plainDecimal(value))
}

export interface Reformatted {
  text: string
  caret: number
}

/**
 * Re-groups the text after an edit whose spaces are all the field's own (`regroupDecision` says so; otherwise the text is
 * left exactly as the browser has it). Typing, delete, paste, drop and undo all come here: the browser's result is used as it is.
 * `caret` is the caret position in `raw`; the returned caret stands after the same characters, ignoring the spaces
 * that were added or removed.
 */
export function regroup(raw: string, caret: number): Reformatted {
  const lead = LEADING.exec(raw)![0]
  const text = groupLeading(raw)
  const grouped = text.length - (raw.length - lead.length) // length of the regrouped leading part
  if (caret >= lead.length) return { text, caret: grouped + caret - lead.length }
  // The caret is inside the leading part: keep it after the same number of non-space characters.
  let keep = caret - (raw.slice(0, caret).match(/ /g)?.length ?? 0)
  let pos = 0
  while (pos < grouped && keep > 0) {
    if (text[pos] !== ' ') keep--
    pos++
  }
  return { text, caret: pos }
}

/**
 * What Backspace or Delete next to an auto space should do. The browser would delete only the space, which the next
 * regroup puts straight back (the caret would be stuck). Instead the digit on the other side of the space goes.
 * Returns null when the key is not next to a space of the leading run, the selection is not collapsed, or the text is
 * not canonical (a space in it may be the user's own).
 */
export function deleteAroundSpace(text: string, start: number, end: number, key: 'Backspace' | 'Delete'): { raw: string; caret: number } | null {
  if (start !== end || !isCanonical(text)) return null
  const lead = LEADING.exec(text)![0].length
  if (key === 'Backspace' && start >= 2 && start <= lead && text[start - 1] === ' ') return { raw: text.slice(0, start - 2) + text.slice(start - 1), caret: start - 2 }
  if (key === 'Delete' && start < lead && text[start] === ' ' && start + 1 < text.length) return { raw: text.slice(0, start + 1) + text.slice(start + 2), caret: start + 1 }
  return null
}
