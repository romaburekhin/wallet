import { describe, expect, it } from 'vitest'
import { evaluateExpression, isFormula, parseAmountInput } from './expression'

const ok = (text: string) => evaluateExpression(text)
const err = (text: string) => {
  const r = evaluateExpression(text)
  expect('error' in r).toBe(true)
  return 'error' in r ? r.error : ''
}

describe('evaluateExpression', () => {
  it('adds, subtracts and multiplies exactly', () => {
    expect(ok('=500+25')).toEqual({ value: '525' })
    expect(ok('=1000-250')).toEqual({ value: '750' })
    expect(ok('=0.1+0.2')).toEqual({ value: '0.3' }) // no float drift
    expect(ok('=1.5*4')).toEqual({ value: '6' })
  })

  it('follows operator precedence', () => {
    expect(ok('=2+3*4')).toEqual({ value: '14' })
    expect(ok('=20-6/2')).toEqual({ value: '17' })
    expect(ok('=10-2-3')).toEqual({ value: '5' }) // left to right
    expect(ok('=100/10/2')).toEqual({ value: '5' })
  })

  it('handles parentheses and unary minus', () => {
    expect(ok('=(2+3)*4')).toEqual({ value: '20' })
    expect(ok('=-5+2')).toEqual({ value: '-3' })
    expect(ok('=-(2+3)')).toEqual({ value: '-5' })
    expect(ok('=3*-2')).toEqual({ value: '-6' })
    expect(ok('=--4')).toEqual({ value: '4' })
    expect(ok('=((1+1))*(2)')).toEqual({ value: '4' })
  })

  it('reads numbers the way the inputs do: group spaces and either decimal separator', () => {
    expect(ok('=1 000 + 2 500')).toEqual({ value: '3500' })
    expect(ok('=1\u2009000\u202f000+1')).toEqual({ value: '1000001' })
    expect(ok('=1,5+2,25')).toEqual({ value: '3.75' })
    expect(ok('=1.5+2.25')).toEqual({ value: '3.75' })
    expect(ok('  = 10 + 5  ')).toEqual({ value: '15' })
  })

  it('rounds division half up to 4 places', () => {
    expect(ok('=1/3')).toEqual({ value: '0.3333' })
    expect(ok('=2/3')).toEqual({ value: '0.6667' })
    expect(ok('=1/8')).toEqual({ value: '0.125' })
    expect(ok('=1/20000')).toEqual({ value: '0.0001' }) // 0.00005 rounds up
    expect(ok('=-2/3')).toEqual({ value: '-0.6667' })
    expect(ok('=10/4')).toEqual({ value: '2.5' })
  })

  it('keeps everything exact and rounds once, at the end', () => {
    expect(ok('=1/3*3')).toEqual({ value: '1' })
    expect(ok('=1/(1/30000)')).toEqual({ value: '30000' })
    expect(ok('=(1/3+1/3+1/3)*100')).toEqual({ value: '100' })
    expect(ok('=0.1/3*30')).toEqual({ value: '1' })
  })

  it('rounds the result to the scale of the field', () => {
    expect(ok('=123.45*1.05*1.05')).toEqual({ value: '136.1036' }) // 136.103625 exactly
    expect(ok('=123.45*1.05*1.05')).toEqual(evaluateExpression('=123.45*1.05*1.05', 4))
    expect(evaluateExpression('=123.45*1.05*1.05', 8)).toEqual({ value: '136.103625' })
    expect(evaluateExpression('=1234.5/7', 8)).toEqual({ value: '176.35714286' })
    expect(evaluateExpression('=1234.5/7', 4)).toEqual({ value: '176.3571' })
    expect(evaluateExpression('=2/3', 8)).toEqual({ value: '0.66666667' })
    expect(evaluateExpression('=1.23456*1.5', 0)).toEqual({ value: '2' })
    expect(evaluateExpression('=-0.00001', 4)).toEqual({ value: '0' }) // no "-0"
    expect(evaluateExpression('=-2/3', 8)).toEqual({ value: '-0.66666667' })
  })

  it('returns zero as a plain 0', () => {
    expect(ok('=5-5')).toEqual({ value: '0' })
    expect(ok('=0*7')).toEqual({ value: '0' })
  })

  it('explains division by zero', () => {
    expect(err('=5/0')).toBe("Can't calculate this: division by zero")
    expect(err('=5/(2-2)')).toMatch(/division by zero/)
    expect(err('=5/0.00')).toMatch(/division by zero/)
  })

  it('rejects garbage with a clear message', () => {
    for (const text of ['=', '=5+', '=*5', '=5**2', '=(1+2', '=1+2)', '=()', '=5 5', '=abc', '=2^3', '=1,234+1', '=1+(2*)']) {
      expect(err(text)).toMatch(/^Can't calculate this: /)
    }
    expect(err('=(1+2')).toMatch(/not closed/)
    expect(err('=1+2)')).toMatch(/without a matching/)
    expect(err('=5+')).toMatch(/ends too early/)
  })

  it('rejects text without a leading = and absurdly long formulas', () => {
    expect(err('5+5')).toMatch(/starts with =/)
    expect(err(`=${'1+'.repeat(300)}1`)).toMatch(/too long/)
  })
})

describe('parseAmountInput', () => {
  it('leaves plain numbers exactly as parseDecimalInput reads them', () => {
    expect(parseAmountInput('1 234,5')).toEqual({ ok: true, value: '1234.5' })
    expect(parseAmountInput('-12')).toEqual({ ok: true, value: '-12' })
    expect(parseAmountInput('1,234')).toMatchObject({ ok: false, error: expect.stringContaining('could mean') })
  })

  it('evaluates formulas and mentions them in the digits hint', () => {
    expect(parseAmountInput('=500+25')).toEqual({ ok: true, value: '525' })
    expect(parseAmountInput('=5/0')).toMatchObject({ ok: false })
    expect(parseAmountInput('abc')).toEqual({ ok: false, error: 'Use digits, or a formula like =500+25.' })
  })

  it('passes the scale of the field to the evaluation', () => {
    expect(parseAmountInput('=1/3')).toEqual({ ok: true, value: '0.3333' })
    expect(parseAmountInput('=1/3', 8)).toEqual({ ok: true, value: '0.33333333' })
  })

  it('knows what a formula is', () => {
    expect(isFormula('=1')).toBe(true)
    expect(isFormula('  =1')).toBe(true)
    expect(isFormula('1=1')).toBe(false)
  })
})
