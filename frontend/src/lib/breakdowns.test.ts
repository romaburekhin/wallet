import { describe, expect, it } from 'vitest'
import { sortByValueDesc } from './breakdowns'

const sort = (values: string[]) =>
  sortByValueDesc(
    values.map((value) => ({ value })),
    (r) => r.value,
  ).map((r) => r.value)

describe('sortByValueDesc', () => {
  it('orders largest first with negatives at the bottom, largest first', () => {
    expect(sort(['-50.0000', '10.5', '-5', '1000.0000', '0'])).toEqual(['1000.0000', '10.5', '0', '-5', '-50.0000'])
  })

  it('compares mixed scales exactly, beyond float precision', () => {
    expect(sort(['9007199254740993.0000', '9007199254740992', '9007199254740993.0001'])).toEqual([
      '9007199254740993.0001',
      '9007199254740993.0000',
      '9007199254740992',
    ])
  })

  it('keeps ties in their original order and does not mutate the input', () => {
    const rows = [
      { k: 'a', value: '5.00' },
      { k: 'b', value: '5' },
      { k: 'c', value: '7' },
    ]
    expect(sortByValueDesc(rows, (r) => r.value).map((r) => r.k)).toEqual(['c', 'a', 'b'])
    expect(rows.map((r) => r.k)).toEqual(['a', 'b', 'c'])
  })
})
