// Parsing of numbers typed by a person: "1 234,56", "1,234.56", "1.234,56", "-0,5", "1'234.5".
// The result is a plain decimal string ("1234.56") built by string manipulation only, never through floats.
// Ambiguous input ("1,234" and "1.234" could be a thousand or a decimal) is rejected with a message whose
// suggestions parse, instead of guessing.

export type ParsedNumber = { ok: true; value: string } | { ok: false; error: string }

// Group separators: space, no-break space, narrow no-break space, thin space, apostrophe. Tabs and newlines are errors.
const GROUP_SEP = /[ \u00a0\u202f\u2009']/
const CONTROL_WS = /[\t\n\r\v\f\u2028\u2029]/
const MINUS = /[\u2212\u2013]/g

const bad = (error: string): ParsedNumber => ({ ok: false, error })

function isGrouped(parts: string[]): boolean {
  // First group 1-3 digits, every following group exactly 3.
  return parts.length > 1 && /^\d{1,3}$/.test(parts[0]) && parts.slice(1).every((p) => /^\d{3}$/.test(p))
}

function finish(sign: string, int: string, frac: string): ParsedNumber {
  const intPart = int.replace(/^0+(?=\d)/, '') || '0'
  const fracPart = frac.replace(/0+$/, '')
  const isZero = intPart === '0' && fracPart === ''
  return { ok: true, value: `${isZero ? '' : sign}${intPart}${fracPart ? `.${fracPart}` : ''}` }
}

/** True when pasted text holds line breaks or tabs, which are never part of a number. */
export function hasControlWhitespace(text: string): boolean {
  return CONTROL_WS.test(text)
}

/**
 * True when pasted text has line breaks or tabs inside it. One trailing line break (\r\n, \r or \n) is fine:
 * copying a single spreadsheet cell puts "1234\r\n" on the clipboard.
 */
export function pasteHasBreaks(text: string): boolean {
  return hasControlWhitespace(text.replace(/(\r\n|\r|\n)$/, ''))
}

/** "1234.5600" -> "1234.56", "10.000" -> "10": an API decimal as editable text (no grouping, no trailing zeros). */
export function plainDecimal(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') || '0' : value
}

function ambiguous(body: string, int: string, frac: string): ParsedNumber {
  return bad(`"${body}" could mean ${int}${frac} or ${int}.${frac}. Type "${int} ${frac}" for ${int}${frac}, or "${int}.${frac}0" for ${int}.${frac}.`)
}

/**
 * An API decimal as text that parseDecimalInput reads back to the same number: plainDecimal, plus a trailing zero when
 * the result would be the ambiguous "12.327" shape (1-3 integer digits, exactly 3 decimals), which the parser rejects.
 * For values the app puts into a field itself (a prefilled rate, an entry being edited).
 */
export function editableDecimal(value: string): string {
  const plain = plainDecimal(value)
  return /^-?[1-9]\d{0,2}\.\d{3}$/.test(plain) ? `${plain}0` : plain
}

/** Normalises typed input to a plain decimal string. Empty input is an error: callers decide whether blank is allowed. */
export function parseDecimalInput(raw: string): ParsedNumber {
  if (CONTROL_WS.test(raw)) return bad('Remove tabs and line breaks.')
  const trimmed = raw.trim().replace(MINUS, '-')
  if (trimmed === '') return bad('Enter a number.')

  let sign = ''
  let body = trimmed
  if (body[0] === '-' || body[0] === '+') {
    sign = body[0] === '-' ? '-' : ''
    body = body.slice(1)
    if (/^ /.test(body)) body = body.trimStart()
  }
  if (!/^[\d.,\u00a0\u202f\u2009' ]+$/.test(body)) return bad('Use digits only, with an optional decimal separator.')
  if (!/\d/.test(body)) return bad('Enter a number.')

  // ---- group separators present: they define the integer part, a lone . or , is the decimal point ----
  if (GROUP_SEP.test(body)) {
    const chunks = body.split(GROUP_SEP)
    if (chunks.some((c) => c === '')) return bad('The thousands separators are misplaced.')
    const head = chunks.slice(0, -1)
    if (!head.every((c) => /^\d+$/.test(c))) return bad('The thousands separators are misplaced.')
    const last = chunks[chunks.length - 1]
    const m = /^(\d+)(?:[.,](\d*))?$/.exec(last)
    if (!m) return bad('The thousands separators are misplaced.')
    if (!isGrouped([...head, m[1]])) return bad('The thousands separators are misplaced.')
    if (last.length > m[1].length && (m[2] ?? '') === '') return bad('Digits are missing after the decimal separator.')
    return finish(sign, [...head, m[1]].join(''), m[2] ?? '')
  }

  const dots = body.split('.').length - 1
  const commas = body.split(',').length - 1

  if (dots === 0 && commas === 0) return finish(sign, body, '')

  if (dots > 0 && commas > 0) {
    // The separator that appears last is the decimal one and must appear once; the other one groups thousands.
    const decimalSep = body.lastIndexOf('.') > body.lastIndexOf(',') ? '.' : ','
    const groupSep = decimalSep === '.' ? ',' : '.'
    const decimalCount = decimalSep === '.' ? dots : commas
    if (decimalCount !== 1) return bad('The decimal separator appears more than once.')
    const [intRaw, frac] = body.split(decimalSep)
    const groups = intRaw.split(groupSep)
    if (!isGrouped(groups)) return bad('The thousands separators are misplaced.')
    if (frac === '') return bad('Digits are missing after the decimal separator.')
    return finish(sign, groups.join(''), frac)
  }

  const sep = dots > 0 ? '.' : ','
  const parts = body.split(sep)

  if (parts.length > 2) {
    // "1,234,567" is grouping; anything else with a repeated separator is a typo.
    if (isGrouped(parts)) return finish(sign, parts.join(''), '')
    return bad(`The "${sep}" appears more than once.`)
  }

  const [int, frac] = parts
  if (frac === '') return bad('Digits are missing after the decimal separator.')
  // A lone separator followed by exactly three digits after a short non-zero integer part reads both ways.
  if (/^[1-9]\d{0,2}$/.test(int) && /^\d{3}$/.test(frac)) return ambiguous(body, int, frac)
  return finish(sign, int, frac)
}

// ---- per-field rules (mirror the backend column types) ----

export type FieldKind = 'balance' | 'qty' | 'price' | 'rate'

const RULES: Record<FieldKind, { places: number; intDigits: number; label: string }> = {
  balance: { places: 4, intDigits: 16, label: 'A balance' },
  qty: { places: 8, intDigits: 16, label: 'A quantity' },
  price: { places: 8, intDigits: 16, label: 'A price' },
  rate: { places: 8, intDigits: 12, label: 'A rate' },
}

/** Parses typed text and checks sign, decimal places and size for the field. Nothing is ever rounded. */
export function parseField(kind: FieldKind, raw: string, parse: (raw: string) => ParsedNumber = parseDecimalInput): ParsedNumber {
  const parsed = parse(raw)
  if (!parsed.ok) return parsed
  const rule = RULES[kind]
  const negative = parsed.value.startsWith('-')
  const [int, frac = ''] = parsed.value.replace('-', '').split('.')
  if (negative && kind !== 'balance') return bad(`${rule.label} cannot be negative.`)
  if (kind === 'rate' && int === '0' && frac === '') return bad('A rate must be greater than zero.')
  if (frac.length > rule.places) return bad(`${rule.label} allows at most ${rule.places} decimal places.`)
  if (int.length > rule.intDigits) return bad(`${rule.label} allows at most ${rule.intDigits} digits before the decimal point.`)
  return parsed
}
