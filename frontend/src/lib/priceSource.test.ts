import { describe, expect, it } from 'vitest'
import { priceSourceUrl } from './priceSource'

describe('priceSourceUrl', () => {
  it('points each source at its instrument page', () => {
    expect(priceSourceUrl('moex', 'ABCD')).toBe('https://www.moex.com/ru/issue.aspx?code=ABCD')
    expect(priceSourceUrl('face_value', 'ABCD')).toBe('https://www.moex.com/ru/issue.aspx?code=ABCD')
    expect(priceSourceUrl('yahoo', 'AB')).toBe('https://finance.yahoo.com/quote/AB')
    expect(priceSourceUrl('coingecko', 'some-coin')).toBe('https://www.coingecko.com/en/coins/some-coin')
  })

  it('escapes the id', () => {
    expect(priceSourceUrl('yahoo', 'A B/C')).toBe('https://finance.yahoo.com/quote/A%20B%2FC')
  })

  it('has no page for manual, last-week, no origin or no id', () => {
    expect(priceSourceUrl('manual', 'ABCD')).toBeNull()
    expect(priceSourceUrl('carried', 'ABCD')).toBeNull()
    expect(priceSourceUrl(null, 'ABCD')).toBeNull()
    expect(priceSourceUrl('moex', null)).toBeNull()
    expect(priceSourceUrl('moex', '  ')).toBeNull()
  })
})
