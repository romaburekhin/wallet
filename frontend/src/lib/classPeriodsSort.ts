import { compareDecimal } from '@/lib/money'
import { PERIOD_KEYS, type PeriodCell, type PeriodKey, type PeriodRow } from '@/lib/classPeriods'

/** A sortable column of the Changes by asset class table: the label, the value, or a period's amount or percent. */
export type PeriodSortKey = 'label' | 'value' | PeriodKey | `${PeriodKey}Pct`
export type PeriodSortDir = 'asc' | 'desc'
/** null: the table's own order (asset classes in their usual order). */
export type PeriodSort = { key: PeriodSortKey; dir: PeriodSortDir } | null

/** The total row of the table (Net worth, Invest portfolio): never clickable, always last. */
export const isTotalRow = (r: PeriodRow): boolean => r.isTotal ?? r.key === 'net'

const KEYS: PeriodSortKey[] = ['label', 'value', ...PERIOD_KEYS, ...PERIOD_KEYS.map((k) => `${k}Pct` as const)]
const storageKey = (id: string) => `wallet.dashboard.classSort.${id}`

/**
 * What a header click does: a new column starts descending for numbers (biggest first) and ascending for the label;
 * the second click flips it; the third goes back to the table's own order.
 */
export function nextPeriodSort(current: PeriodSort, key: PeriodSortKey): PeriodSort {
  const first: PeriodSortDir = key === 'label' ? 'asc' : 'desc'
  if (current === null || current.key !== key) return { key, dir: first }
  if (current.dir === first) return { key, dir: first === 'asc' ? 'desc' : 'asc' }
  return null
}

/** The figure a row is sorted by; null (a dash in the table) always sorts last, whatever the direction. */
function figure(row: PeriodRow, key: Exclude<PeriodSortKey, 'label'>): string | null {
  if (key === 'value') return row.value
  const percent = key.endsWith('Pct')
  const cell: PeriodCell = row.cells[(percent ? key.slice(0, -3) : key) as PeriodKey]
  if (cell.kind !== 'value') return null
  return percent ? (cell.percent ?? null) : cell.delta
}

function compareRows(a: PeriodRow, b: PeriodRow, sort: NonNullable<PeriodSort>): number {
  const sign = sort.dir === 'asc' ? 1 : -1
  if (sort.key === 'label') return sign * a.label.localeCompare(b.label)
  const x = figure(a, sort.key)
  const y = figure(b, sort.key)
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
  return sign * compareDecimal(x, y)
}

/**
 * The rows in the chosen order. Total rows stay at the bottom in their own order; the assets under a class are sorted
 * the same way. Ties keep the table's own order (the sort is stable). With no sort the rows come back as given.
 */
export function sortPeriodRows(rows: PeriodRow[], sort: PeriodSort): PeriodRow[] {
  if (sort === null) return rows
  const sorted = rows
    .filter((r) => !isTotalRow(r))
    .map((r) => (r.children ? { ...r, children: [...r.children].sort((a, b) => compareRows(a, b, sort)) } : r))
    .sort((a, b) => compareRows(a, b, sort))
  return [...sorted, ...rows.filter(isTotalRow)]
}

/** The table's remembered sort, or its own order when nothing valid is stored or storage is unavailable. */
export function loadPeriodSort(id: string | undefined): PeriodSort {
  if (!id) return null
  try {
    const raw = window.localStorage.getItem(storageKey(id))
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (typeof parsed === 'object' && parsed !== null && 'key' in parsed && 'dir' in parsed) {
      const { key, dir } = parsed as { key: unknown; dir: unknown }
      if (KEYS.includes(key as PeriodSortKey) && (dir === 'asc' || dir === 'desc')) return { key: key as PeriodSortKey, dir }
    }
  } catch {
    /* storage blocked or the value is garbage: the table's own order */
  }
  return null
}

export function savePeriodSort(id: string | undefined, sort: PeriodSort): void {
  if (!id) return
  try {
    if (sort === null) window.localStorage.removeItem(storageKey(id))
    else window.localStorage.setItem(storageKey(id), JSON.stringify(sort))
  } catch {
    /* storage blocked or full: the choice just is not remembered */
  }
}
