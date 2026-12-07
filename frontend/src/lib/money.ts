// Money helpers. API money fields are decimal strings ("1234.5600"). Exact totals are formatted straight
// from the string (Intl.NumberFormat accepts decimal strings and rounds them exactly) and any arithmetic
// (deltas, shares) uses BigInt on scaled integers, never floats.
// Number() appears only in toPlotNumber(), for chart geometry where sub-pixel precision is irrelevant.

const LOCALE = 'en-US'

type Decimal = `${number}`

const cache = new Map<string, Intl.NumberFormat>()
function nf(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(options)
  let f = cache.get(key)
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, options)
    cache.set(key, f)
  }
  return f
}

export interface MoneyOptions {
  /** Fraction digits shown. Default 2. Use 0 for large headline totals. */
  digits?: number
  /** Always show +/- (for deltas). Values that round to zero get no sign. */
  signed?: boolean
  /** Show the currency symbol. Default true; false gives plain grouped digits ("200,000") for tables whose header names the currency. */
  symbol?: boolean
}

/** "$1,234,567.89" / "₽12,345,678" from a decimal string. Never renders "-0". */
export function formatMoney(value: string, ccy = 'RUB', opts: MoneyOptions = {}): string {
  const digits = opts.digits ?? 2
  if (opts.symbol === false) {
    return nf({ minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: opts.signed ? 'exceptZero' : 'negative' }).format(value as Decimal)
  }
  return nf({
    style: 'currency',
    currency: ccy,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    signDisplay: opts.signed ? 'exceptZero' : 'negative',
  }).format(value as Decimal)
}

/** Compact currency from a plain number: "₽12M" / "₽12.3M" on chart axes (up to `digits`), "₽12.35M" in tooltips (`exact`: always `digits`). */
export function formatCompact(value: number, ccy = 'RUB', digits = 1, exact = false): string {
  return nf({
    style: 'currency',
    currency: ccy,
    currencyDisplay: 'narrowSymbol',
    notation: 'compact',
    minimumFractionDigits: exact ? digits : 0,
    maximumFractionDigits: digits,
  }).format(value)
}

/** Compact currency for chart tooltips, always two decimals: "₽5.62M". */
export const formatTooltipMoney = (value: number, ccy = 'RUB'): string => formatCompact(value, ccy, 2, true)

/** Quantities and prices without currency: "0.12345678". */
export function formatNumber(value: string, maxDigits = 8): string {
  return nf({ minimumFractionDigits: 0, maximumFractionDigits: maxDigits, signDisplay: 'negative' }).format(
    value as Decimal,
  )
}

/** Plain number for chart geometry only. Never feed the result back into money math. */
export function toPlotNumber(value: string): number {
  return Number(value)
}

/** "Sep 22, 2024" or "Sep 2024" for chart axes. */
export function formatDate(iso: string, style: 'long' | 'short' = 'long'): string {
  const d = new Date(`${iso}T00:00:00Z`)
  return new Intl.DateTimeFormat(
    LOCALE,
    style === 'long'
      ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
      : { month: 'short', year: 'numeric', timeZone: 'UTC' },
  ).format(d)
}

/** "Nov 14", or "Dec 23, 2025" when `withYear` is set. */
export function formatMonthDay(iso: string, withYear = false): string {
  return new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' as const } : {}), timeZone: 'UTC' }).format(
    new Date(`${iso}T00:00:00Z`),
  )
}

// ---- exact decimal arithmetic on strings ----

interface Scaled {
  value: bigint
  scale: number
}

const DECIMAL_RE = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/

/** Parses "-12.50", "0E-12", "1e3" into an integer and a scale (value / 10^scale). Throws on garbage. */
function parse(s: string): Scaled {
  const m = typeof s === 'string' ? DECIMAL_RE.exec(s.trim()) : null
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) throw new Error(`Invalid decimal string: ${JSON.stringify(s)}`)
  const [, sign, int, frac = '', exp = '0'] = m
  let value = BigInt(int + frac || '0')
  let scale = frac.length - Number(exp)
  if (scale < 0) {
    value *= 10n ** BigInt(-scale)
    scale = 0
  }
  return { value: sign === '-' ? -value : value, scale }
}

function align(a: string, b: string): { a: bigint; b: bigint; scale: number } {
  const x = parse(a)
  const y = parse(b)
  const scale = Math.max(x.scale, y.scale)
  return {
    a: x.value * 10n ** BigInt(scale - x.scale),
    b: y.value * 10n ** BigInt(scale - y.scale),
    scale,
  }
}

function fromScaled(v: bigint, scale: number): string {
  const neg = v < 0n
  const digits = (neg ? -v : v).toString().padStart(scale + 1, '0')
  const int = digits.slice(0, digits.length - scale)
  const frac = digits.slice(digits.length - scale)
  return `${neg ? '-' : ''}${int}${scale > 0 ? `.${frac}` : ''}`
}

/** a + b as an exact decimal string. */
export function decimalAdd(a: string, b: string): string {
  const x = align(a, b)
  return fromScaled(x.a + x.b, x.scale)
}

/** a - b as an exact decimal string. */
export function decimalSub(a: string, b: string): string {
  const x = align(a, b)
  return fromScaled(x.a - x.b, x.scale)
}

/** a * b as an exact decimal string (the scales add up: "0.12" x "0.87" -> "0.1044"). Accepts exponent strings like "1.2E-1". */
export function decimalMul(a: string, b: string): string {
  const x = parse(a)
  const y = parse(b)
  return fromScaled(x.value * y.value, x.scale + y.scale)
}

/** Exact sum of decimal strings ("0" for an empty list). */
export function decimalSum(values: string[]): string {
  return values.reduce((acc, v) => {
    const x = align(acc, v)
    return fromScaled(x.a + x.b, x.scale)
  }, '0')
}

/**
 * a / b as an exact decimal string with `digits` fraction digits (default 2), rounded half up (ties go away from zero).
 * BigInt only, no floats. Throws on a zero divisor.
 */
export function divideDecimal(a: string, b: string, digits = 2): string {
  const x = align(a, b)
  if (x.b === 0n) throw new Error('Division by zero')
  const negative = (x.a < 0n) !== (x.b < 0n)
  const num = (x.a < 0n ? -x.a : x.a) * 10n ** BigInt(digits)
  const den = x.b < 0n ? -x.b : x.b
  let q = num / den
  if ((num % den) * 2n >= den) q += 1n
  return fromScaled(negative ? -q : q, digits)
}

/** Absolute value as a decimal string. */
export function decimalAbs(a: string): string {
  const x = parse(a)
  return fromScaled(x.value < 0n ? -x.value : x.value, x.scale)
}

/** -1 | 0 | 1 */
export function compareDecimal(a: string, b: string): number {
  const x = align(a, b)
  return x.a < x.b ? -1 : x.a > x.b ? 1 : 0
}

/** True only for values strictly below zero ("-0.0000" is not negative). */
export function isNegative(value: string): boolean {
  return compareDecimal(value, '0') < 0
}

export function isZero(value: string): boolean {
  return compareDecimal(value, '0') === 0
}

/** True when the value displays as zero with 0 fraction digits, i.e. |value| < 0.5 (a change shown as "₽0"). */
export function roundsToZero(value: string): boolean {
  return compareDecimal(decimalAbs(value), '0.5') < 0
}

/** True when |value| is below one currency unit, i.e. visually "no change". */
export function isFlat(value: string): boolean {
  return compareDecimal(decimalAbs(value), '1') < 0
}

/**
 * part / whole * 100 with `digits` (default 2) fraction digits, as a decimal string ("12.34"). Truncates toward zero.
 * A zero whole gives "0.00". Callers that want a percent change must pass |previous| as the whole.
 */
export function percentOf(part: string, whole: string, digits = 2): string {
  const x = align(part, whole)
  if (x.b === 0n) return fromScaled(0n, digits)
  return fromScaled((x.a * 100n * 10n ** BigInt(digits)) / x.b, digits)
}

/** Formats a change in percentage points, signed, one decimal: "+0.4 pp". */
export function formatPoints(points: string): string {
  const n = nf({ minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(points as Decimal)
  return `${n} pp`
}

/** True when a pp change displays as zero at one decimal (|change| < 0.05). */
export function isFlatPoints(points: string): boolean {
  return compareDecimal(decimalAbs(points), '0.05') < 0
}

/** Formats a percent decimal string: "12.3%". */
export function formatPercent(percent: string, signed = false): string {
  const n = nf({
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: signed ? 'exceptZero' : 'negative',
  }).format(percent as Decimal)
  return `${n}%`
}
