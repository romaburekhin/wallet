import { describe, expect, it } from 'vitest'
import { niceCeil, percentileAbs, robustBound } from './weeklyChanges'

describe('percentileAbs', () => {
  it('takes the nearest-rank 95th percentile of the absolute values', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1) // 1..20
    expect(percentileAbs(values)).toBe(19)
    expect(percentileAbs(values.map((v) => -v))).toBe(19)
  })

  it('is the maximum for a few points and 0 for none', () => {
    expect(percentileAbs([1, -7, 3])).toBe(7)
    expect(percentileAbs([])).toBe(0)
  })
})

describe('niceCeil', () => {
  it('rounds up to 1, 2, 2.5, 5 or 10 times a power of ten', () => {
    expect(niceCeil(0.3)).toBe(0.5)
    expect(niceCeil(1)).toBe(1)
    expect(niceCeil(1.01)).toBe(2)
    expect(niceCeil(2.2)).toBe(2.5)
    expect(niceCeil(3)).toBe(5)
    expect(niceCeil(5.3)).toBe(10)
    expect(niceCeil(5_300_000)).toBe(10_000_000)
    expect(niceCeil(120)).toBe(200)
  })

  it('gives 1 for zero or negative input', () => {
    expect(niceCeil(0)).toBe(1)
    expect(niceCeil(-4)).toBe(1)
  })
})

describe('robustBound', () => {
  it('keeps percent between 5 and 25', () => {
    expect(robustBound([0.4, -0.2], 'percent')).toBe(5)
    expect(robustBound([], 'percent')).toBe(5)
    expect(robustBound([8, -3], 'percent')).toBe(10)
    expect(robustBound([110, 90, 80], 'percent')).toBe(25)
  })

  it('has no fixed minimum or maximum in amounts', () => {
    expect(robustBound([120_000, -80_000], 'amount')).toBe(200_000)
    expect(robustBound([3, -2], 'amount')).toBe(5)
    expect(robustBound([], 'amount')).toBe(1)
  })
})
