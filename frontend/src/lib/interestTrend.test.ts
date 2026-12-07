import { describe, expect, it } from 'vitest'
import { interestTrendPoints } from './interestTrend'

const totals = [null, null, '100', '120', null, '90', null, null, null, null, '40', null]
const plan = ['10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21']

describe('interestTrendPoints', () => {
  it('runs from the first month with interest to the check-in month, which is partial', () => {
    const points = interestTrendPoints(totals, plan, 11)
    expect(points.map((p) => p.label)).toEqual(['Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'])
    expect(points[0]).toEqual({ month: 3, label: 'Mar', actual: '100', plan: '12', partial: false })
    expect(points.at(-1)).toEqual({ month: 11, label: 'Nov', actual: '40', plan: '20', partial: true })
    expect(points[2].actual).toBeNull() // May: no entries
  })

  it('has no plan values without a plan', () => {
    expect(interestTrendPoints(totals, undefined, 4).map((p) => p.plan)).toEqual([null, null])
  })

  it('starts in January when nothing was received yet, or when the first interest is after the check-in month', () => {
    expect(interestTrendPoints(Array(12).fill(null), plan, 2).map((p) => p.label)).toEqual(['Jan', 'Feb'])
    expect(interestTrendPoints(totals, plan, 2).map((p) => p.label)).toEqual(['Jan', 'Feb'])
  })
})
