import { describe, expect, it } from 'vitest'
import { ariaSort, nextSort, sortRows } from './sorting'

describe('nextSort', () => {
  it('starts a text column ascending and a number column descending, then flips', () => {
    expect(nextSort(null, 'name', false)).toEqual({ key: 'name', dir: 'asc' })
    expect(nextSort(null, 'now', true)).toEqual({ key: 'now', dir: 'desc' })
    expect(nextSort({ key: 'now', dir: 'desc' }, 'now', true)).toEqual({ key: 'now', dir: 'asc' })
    expect(nextSort({ key: 'now', dir: 'asc' }, 'name', false)).toEqual({ key: 'name', dir: 'asc' })
  })
})

describe('sortRows', () => {
  const rows = [{ v: '9007199254740993.01' }, { v: '9007199254740993.02' }, { v: '-5' }, { v: null }]
  it('compares decimals exactly, beyond float precision', () => {
    const asc = sortRows(rows, (r) => ({ decimal: r.v }), 'asc').map((r) => r.v)
    expect(asc).toEqual(['-5', '9007199254740993.01', '9007199254740993.02', null])
  })
  it('keeps missing values last in both directions', () => {
    expect(sortRows(rows, (r) => ({ decimal: r.v }), 'desc').map((r) => r.v)).toEqual(['9007199254740993.02', '9007199254740993.01', '-5', null])
  })
  it('sorts text and keeps ties in input order', () => {
    const named = [
      { n: 'b', i: 1 },
      { n: 'a', i: 2 },
      { n: 'b', i: 3 },
    ]
    expect(sortRows(named, (r) => ({ text: r.n }), 'asc').map((r) => r.i)).toEqual([2, 1, 3])
  })
  it('does not mutate the input', () => {
    const input = [{ v: '2' }, { v: '1' }]
    sortRows(input, (r) => ({ decimal: r.v }), 'asc')
    expect(input.map((r) => r.v)).toEqual(['2', '1'])
  })
})

describe('ariaSort', () => {
  it('names the direction of the sorted column only', () => {
    expect(ariaSort({ key: 'a', dir: 'asc' }, 'a')).toBe('ascending')
    expect(ariaSort({ key: 'a', dir: 'desc' }, 'a')).toBe('descending')
    expect(ariaSort({ key: 'a', dir: 'desc' }, 'b')).toBe('none')
    expect(ariaSort(null, 'a')).toBe('none')
  })
})
