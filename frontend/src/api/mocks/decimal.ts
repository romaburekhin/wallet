// Mock-only exact decimal helpers (BigInt on scaled integers). The real server does this math; the mocks need it so
// the wizard behaves like the real thing (value = qty * price, base = value * fx rate).

interface Scaled {
  v: bigint
  s: number
}

function parse(input: string | number): Scaled {
  const str = String(input).trim()
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(str)
  if (!m || (m[2] === '' && !m[3])) throw new Error(`Not a decimal: ${JSON.stringify(input)}`)
  const frac = m[3] ?? ''
  const v = BigInt(`${m[2]}${frac}` || '0')
  return { v: m[1] === '-' ? -v : v, s: frac.length }
}

/** Rounds half away from zero to `scale` fraction digits and renders a fixed-scale string. */
function render(x: Scaled, scale: number): string {
  let { v } = x
  if (x.s > scale) {
    const div = 10n ** BigInt(x.s - scale)
    const neg = v < 0n
    const abs = neg ? -v : v
    const q = (abs + div / 2n) / div
    v = neg ? -q : q
  } else if (x.s < scale) {
    v *= 10n ** BigInt(scale - x.s)
  }
  const neg = v < 0n
  const digits = (neg ? -v : v).toString().padStart(scale + 1, '0')
  const int = digits.slice(0, digits.length - scale)
  const frac = digits.slice(digits.length - scale)
  const out = scale > 0 ? `${int}.${frac}` : int
  return neg && /[1-9]/.test(out) ? `-${out}` : out
}

export function toFixed(value: string | number, scale: number): string {
  return render(parse(value), scale)
}

/** a * b rounded to `scale` digits. */
export function mulFixed(a: string | number, b: string | number, scale: number): string {
  const x = parse(a)
  const y = parse(b)
  return render({ v: x.v * y.v, s: x.s + y.s }, scale)
}

/** Fraction digits after dropping trailing zeros ("1.2300" has 2). */
export function decimalPlaces(value: string | number): number {
  const frac = String(value).trim().replace(/^[+-]/, '').split('.')[1] ?? ''
  return frac.replace(/0+$/, '').length
}

export function integerDigits(value: string | number): number {
  const int = String(value).trim().replace(/^[+-]/, '').split('.')[0].replace(/^0+/, '')
  return int.length
}

export function isNegativeValue(value: string | number): boolean {
  return parse(value).v < 0n
}

export function isPositive(value: string | number): boolean {
  return parse(value).v > 0n
}
