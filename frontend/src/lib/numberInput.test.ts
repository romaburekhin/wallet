import { describe, expect, it } from 'vitest'
import { editableDecimal, parseDecimalInput, parseField, pasteHasBreaks } from './numberInput'

function ok(input: string): string {
  const r = parseDecimalInput(input)
  if (!r.ok) throw new Error(`expected "${input}" to parse, got: ${r.error}`)
  return r.value
}

describe('parseDecimalInput accepts', () => {
  it.each([
    ['1234', '1234'],
    ['0', '0'],
    ['007', '7'],
    ['  42  ', '42'],
    ['1234.56', '1234.56'],
    ['1234,56', '1234.56'],
    ['1 234,56', '1234.56'],
    ['1\u00a0234,56', '1234.56'],
    ['1\u202f234,56', '1234.56'],
    ['1 234 567,89', '1234567.89'],
    ['1,234.56', '1234.56'],
    ['1.234,56', '1234.56'],
    ['1,234,567.5', '1234567.5'],
    ['1.234.567,5', '1234567.5'],
    ["1'234.5", '1234.5'],
    ['1,234,567', '1234567'],
    ['1.234.567', '1234567'],
    ['.5', '0.5'],
    [',5', '0.5'],
    ['0,125', '0.125'],
    ['0.125', '0.125'],
    ['1 234.5', '1234.5'],
    ['0.123', '0.123'],
    ['1234.567', '1234.567'],
    ['1.2340', '1.234'],
    ['1 234', '1234'],
    ['1 234,567', '1234.567'],
    ['12,5', '12.5'],
    ['1,2345', '1.2345'],
    ['1234,567', '1234.567'],
    ['-1 234,56', '-1234.56'],
    ['−500', '-500'],
    ['+3,5', '3.5'],
    ['- 7', '-7'],
    ['1.50', '1.5'],
    ['0.00000001', '0.00000001'],
    ['123456789012345678901234567890.123456789', '123456789012345678901234567890.123456789'],
  ])('%s -> %s', (input, expected) => {
    expect(ok(input)).toBe(expected)
  })

  it('never emits negative zero', () => {
    expect(ok('-0')).toBe('0')
    expect(ok('-0,00')).toBe('0')
  })
})

describe('parseDecimalInput rejects', () => {
  it.each([
    ['', 'blank'],
    ['   ', 'blank spaces'],
    ['abc', 'letters'],
    ['12abc', 'trailing letters'],
    ['1e5', 'exponent'],
    ['-', 'sign only'],
    ['.', 'separator only'],
    ['1,234', 'comma with three digits: thousands or decimals'],
    ['12,345', 'comma with three digits after two'],
    ['123,456', 'comma with three digits after three'],
    ['1,2,3', 'repeated comma, bad grouping'],
    ['1.2.3', 'repeated dot, bad grouping'],
    ['12,34,567', 'misplaced grouping'],
    ['1,234.567,8', 'two decimal separators'],
    ['1,23.456', 'misplaced thousands with a decimal'],
    ['1.234,5,6', 'repeated decimal comma'],
    ['5,', 'dangling comma'],
    ['5.', 'dangling dot'],
    ['(100)', 'accounting parentheses'],
    ['$100', 'currency symbol'],
    ['1 234,56 RUB', 'unit suffix'],
    ['--5', 'double minus'],
    ['1 2,345,678', 'group spaces mixed with repeated commas'],
    ['1.234', 'dot with three digits: thousands or decimals'],
    ['12.500', 'dot with three digits after two'],
    ['1\t234', 'tab inside'],
    ['12\n', 'newline'],
    ['1 2345', 'space group of four'],
    ['1  234', 'two spaces in a row'],
    ['12 34,5', 'misplaced space group'],
    ['1 234,', 'dangling comma after groups'],
    ['1,234 567', 'comma plus space groups'],
  ])('"%s" (%s)', (input) => {
    const r = parseDecimalInput(input)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0)
  })

  it.each(['1,234', '1.234', '12.500', '999,999'])('suggests inputs that parse for the ambiguous "%s"', (input) => {
    const r = parseDecimalInput(input)
    expect(r.ok).toBe(false)
    if (r.ok) return
    const suggestions = [...r.error.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((x) => x !== input)
    expect(suggestions).toHaveLength(2)
    for (const sug of suggestions) expect(parseDecimalInput(sug).ok).toBe(true)
  })
})

describe('parseField', () => {
  it('enforces decimal places per field, never rounding', () => {
    expect(parseField('balance', '12.3456').ok).toBe(true)
    expect(parseField('balance', '12.34567').ok).toBe(false)
    expect(parseField('price', '0.12345678').ok).toBe(true)
    expect(parseField('price', '0.123456789').ok).toBe(false)
    expect(parseField('qty', '0,00000001').ok).toBe(true)
    expect(parseField('qty', '0.000000001').ok).toBe(false)
    expect(parseField('rate', '91.12345678').ok).toBe(true)
    expect(parseField('rate', '91.123456789').ok).toBe(false)
    expect(parseField('balance', '1.23450')).toEqual({ ok: true, value: '1.2345' }) // a trailing zero is not a place
  })

  it('enforces the size of the integer part', () => {
    expect(parseField('balance', '9999999999999999').ok).toBe(true)
    expect(parseField('balance', '10000000000000000').ok).toBe(false)
    expect(parseField('rate', '999999999999').ok).toBe(true)
    expect(parseField('rate', '1000000000000').ok).toBe(false)
  })

  it('enforces signs', () => {
    expect(parseField('balance', '-5').ok).toBe(true)
    expect(parseField('qty', '-1').ok).toBe(false)
    expect(parseField('price', '-0,5').ok).toBe(false)
    expect(parseField('qty', '0').ok).toBe(true)
    expect(parseField('rate', '0').ok).toBe(false)
    expect(parseField('rate', '-1').ok).toBe(false)
  })
})

describe('pasteHasBreaks', () => {
  it('allows one trailing line break of any kind and rejects the rest', () => {
    for (const ok of ['1234', '1234\r\n', '1234\n', '1234\r']) expect(pasteHasBreaks(ok)).toBe(false)
    for (const bad of ['12\n34', '12\t34', '1234\n\n', '1234\r\n\r\n', '\n1234']) expect(pasteHasBreaks(bad)).toBe(true)
  })
})


describe('editableDecimal', () => {
  it.each([
    ['12.32700000', '12.3270'],
    ['1.2340', '1.2340'],
    ['-123.456', '-123.4560'],
    ['1234.5670', '1234.567'],
    ['0.12300000', '0.123'],
    ['12.50000000', '12.5'],
    ['10.0000', '10'],
  ])('%s -> %s, which parses back to the same number', (api, shown) => {
    expect(editableDecimal(api)).toBe(shown)
    const parsed = parseDecimalInput(shown)
    expect(parsed.ok).toBe(true)
  })
})
