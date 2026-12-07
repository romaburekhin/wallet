import { describe, expect, it } from 'vitest'
import { ApiError, apiErrorMessage } from './errors'

describe('apiErrorMessage', () => {
  it('uses a string detail as is (409 conflicts)', () => {
    expect(apiErrorMessage(409, { detail: 'A draft already exists.' })).toBe('A draft already exists.')
  })

  it('joins FastAPI validation errors with their field, dropping the "body" prefix', () => {
    const detail = [
      { loc: ['body', 0, 'value_ccy'], msg: 'Input should be a valid number', type: 'x' },
      { loc: ['body', 1, 'qty'], msg: 'Too many decimal places', type: 'y' },
    ]
    expect(apiErrorMessage(422, { detail })).toBe('0.value_ccy: Input should be a valid number; 1.qty: Too many decimal places')
  })

  it('handles a validation error without a loc', () => {
    expect(apiErrorMessage(422, { detail: [{ msg: 'Bad' }] })).toBe('Bad')
  })

  it('names 501 as not built yet', () => {
    expect(apiErrorMessage(501, undefined)).toMatch(/Not implemented/)
  })

  it.each([
    ['no body', undefined],
    ['a plain string body', 'Internal Server Error'],
    ['an empty detail array', { detail: [] }],
    ['a detail without messages', { detail: [{ foo: 1 }] }],
    ['null', null],
  ])('falls back to the status for %s', (_name, body) => {
    expect(apiErrorMessage(500, body)).toBe('Request failed (HTTP 500)')
  })
})

describe('ApiError', () => {
  it('keeps the status and the raw detail', () => {
    const e = new ApiError(422, { detail: [{ loc: ['body'], msg: 'x' }] })
    expect(e).toBeInstanceOf(Error)
    expect(e.status).toBe(422)
    expect(Array.isArray(e.detail)).toBe(true)
  })

  it('has an undefined detail when the body had none', () => {
    expect(new ApiError(500, 'text').detail).toBeUndefined()
  })
})
