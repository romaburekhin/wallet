// Spreadsheet-style formulas in number inputs: "=500+25" is 525. Numbers use the same syntax the inputs accept
// (parseDecimalInput: group spaces, "," or "." as the decimal separator); operators are + - * / with unary minus and
// parentheses. Recursive descent over exact fractions (BigInt numerator / denominator): no eval, no floats, and nothing is
// rounded until the end, so =1/3*3 is 1. The final result is rounded once, half up (ties away from zero), to the scale of the
// field it is typed into. Text without a leading "=" is a plain number.

import { parseDecimalInput, plainDecimal, type ParsedNumber } from './numberInput'

export type Evaluated = { value: string } | { error: string }

const HINT = 'Use digits, or a formula like =500+25.'
const NUMBER_CHARS = /[\d.,\u00a0\u202f\u2009' ]/
const MAX_LENGTH = 500 // the backend's limit for a stored formula
/** Fraction digits of the plan cells and balances (the database scale); quantities and prices pass 8. */
export const DEFAULT_SCALE = 4

class FormulaError extends Error {}
const fail = (why: string): never => {
  throw new FormulaError(`Can't calculate this: ${why}`)
}

/** True when the text is a formula, i.e. starts with "=" (leading spaces allowed). */
export function isFormula(text: string): boolean {
  return text.trimStart().startsWith('=')
}

type Op = '+' | '-' | '*' | '/' | '(' | ')'
type Token = { kind: 'num'; text: string } | { kind: 'op'; text: Op }

const OP_ALIASES: Record<string, Op> = { '−': '-', '–': '-', '×': '*', '÷': '/' }

function tokenize(src: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if ('+-*/()'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch as Op })
      i++
    } else if (OP_ALIASES[ch]) {
      tokens.push({ kind: 'op', text: OP_ALIASES[ch] })
      i++
    } else if (NUMBER_CHARS.test(ch)) {
      let j = i
      while (j < src.length && NUMBER_CHARS.test(src[j])) j++
      const text = src.slice(i, j).trim()
      if (text !== '') tokens.push({ kind: 'num', text })
      i = j
    } else {
      return fail(`"${ch}" is not allowed in a formula`)
    }
  }
  return tokens
}

/** An exact rational: value = n / d with d > 0, reduced. */
interface Frac {
  n: bigint
  d: bigint
}

const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) [x, y] = [y, x % y]
  return x
}

function frac(n: bigint, d: bigint): Frac {
  if (d < 0n) {
    n = -n
    d = -d
  }
  const g = gcd(n, d) || 1n
  return { n: n / g, d: d / g }
}

const add = (a: Frac, b: Frac) => frac(a.n * b.d + b.n * a.d, a.d * b.d)
const sub = (a: Frac, b: Frac) => frac(a.n * b.d - b.n * a.d, a.d * b.d)
const mul = (a: Frac, b: Frac) => frac(a.n * b.n, a.d * b.d)

/** "-12.5" (as parseDecimalInput returns it) to a fraction. */
function fromDecimal(value: string): Frac {
  const [int, fraction = ''] = value.replace('-', '').split('.')
  const n = BigInt(int + fraction)
  return frac(value.startsWith('-') ? -n : n, 10n ** BigInt(fraction.length))
}

/** Rounds once, half up (ties away from zero), to `scale` fraction digits. */
function toDecimal(f: Frac, scale: number): string {
  const negative = f.n < 0n
  const abs = negative ? -f.n : f.n
  const q = (abs * 10n ** BigInt(scale) * 2n + f.d) / (2n * f.d)
  const digits = q.toString().padStart(scale + 1, '0')
  const int = digits.slice(0, digits.length - scale)
  const fraction = digits.slice(digits.length - scale)
  return `${negative && q !== 0n ? '-' : ''}${int}${scale > 0 ? `.${fraction}` : ''}`
}

function run(tokens: Token[], scale: number): string {
  let pos = 0
  const peek = () => tokens[pos]
  const isOp = (t: Token | undefined, ...ops: string[]) => t?.kind === 'op' && ops.includes(t.text)

  function atom(): Frac {
    const t = tokens[pos++]
    if (!t) return fail('the formula ends too early')
    if (t.kind === 'num') {
      const parsed = parseDecimalInput(t.text)
      if (!parsed.ok) return fail(`"${t.text}": ${parsed.error}`)
      return fromDecimal(parsed.value)
    }
    if (t.text === '(') {
      const inner = sum()
      if (!isOp(tokens[pos++], ')')) return fail('a parenthesis is not closed')
      return inner
    }
    if (t.text === ')') return fail('there is a ")" without a matching "("')
    return fail(`"${t.text}" needs a number before and after it`)
  }

  function unary(): Frac {
    if (isOp(peek(), '-')) {
      pos++
      const inner = unary()
      return { n: -inner.n, d: inner.d }
    }
    if (isOp(peek(), '+')) {
      pos++
      return unary()
    }
    return atom()
  }

  function product(): Frac {
    let acc = unary()
    while (isOp(peek(), '*', '/')) {
      const op = tokens[pos++].text
      const rhs = unary()
      if (op === '*') acc = mul(acc, rhs)
      else {
        if (rhs.n === 0n) return fail('division by zero')
        acc = frac(acc.n * rhs.d, acc.d * rhs.n)
      }
    }
    return acc
  }

  function sum(): Frac {
    let acc = product()
    while (isOp(peek(), '+', '-')) {
      const op = tokens[pos++].text
      const rhs = product()
      acc = op === '+' ? add(acc, rhs) : sub(acc, rhs)
    }
    return acc
  }

  if (tokens.length === 0) return fail('the formula is empty')
  const value = sum()
  if (pos < tokens.length) {
    const t = tokens[pos]
    return fail(t.kind === 'op' && t.text === ')' ? 'there is a ")" without a matching "("' : 'two numbers in a row need an operator between them')
  }
  return toDecimal(value, scale)
}

/**
 * Evaluates "=..." text to a plain decimal string (no trailing zeros, "0" for zero), or explains what is wrong. The whole
 * formula is exact; only the result is rounded, once, half up to `scale` fraction digits (4 by default).
 */
export function evaluateExpression(text: string, scale = DEFAULT_SCALE): Evaluated {
  const src = text.trim()
  if (!src.startsWith('=')) return { error: "Can't calculate this: a formula starts with =" }
  if (src.length > MAX_LENGTH) return { error: "Can't calculate this: the formula is too long" }
  try {
    return { value: plainDecimal(run(tokenize(src.slice(1)), scale)) }
  } catch (e) {
    if (e instanceof FormulaError) return { error: e.message }
    throw e
  }
}

/** Like `parseDecimalInput`, and a formula starting with "=" is evaluated to `scale` places. The hint on bad input mentions formulas. */
export function parseAmountInput(raw: string, scale = DEFAULT_SCALE): ParsedNumber {
  if (isFormula(raw)) {
    const r = evaluateExpression(raw, scale)
    return 'value' in r ? { ok: true, value: r.value } : { ok: false, error: r.error }
  }
  const parsed = parseDecimalInput(raw)
  if (!parsed.ok && parsed.error.startsWith('Use digits only')) return { ok: false, error: HINT }
  return parsed
}
