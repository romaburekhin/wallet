import { compareDecimal } from '@/lib/money'

export type SortDir = 'asc' | 'desc'
export interface SortState<K extends string> {
  key: K
  dir: SortDir
}

/**
 * What a header click does: a new column starts in its natural direction (text A-Z, numbers largest first),
 * the same column flips. There is no "unsorted" state: the table's default order is the state before any click.
 */
export function nextSort<K extends string>(current: SortState<K> | null, key: K, numeric: boolean): SortState<K> {
  if (current?.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: numeric ? 'desc' : 'asc' }
}

export type SortValue = { text: string } | { decimal: string | null }

/**
 * Sorts a copy of `rows` by `value(row)`. Decimals are compared exactly (compareDecimal, never Number); a null decimal
 * (a percent with no base) goes after the others in both directions. Ties keep their input order.
 */
export function sortRows<T>(rows: readonly T[], value: (row: T) => SortValue, dir: SortDir): T[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = value(a)
    const y = value(b)
    if ('text' in x && 'text' in y) return sign * x.text.localeCompare(y.text)
    if ('decimal' in x && 'decimal' in y) {
      if (x.decimal === null || y.decimal === null) return Number(x.decimal === null) - Number(y.decimal === null)
      return sign * compareDecimal(x.decimal, y.decimal)
    }
    return 0
  })
}

export function ariaSort(state: SortState<string> | null, key: string): 'ascending' | 'descending' | 'none' {
  return state?.key === key ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none'
}
