// Spreadsheet-style keyboard navigation over a grid whose rows have different editable columns.
// `rows[r]` lists the editable column ids of row r in ascending order (empty = read-only row).

export type NavKey = 'Enter' | 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Tab'

export interface Cell {
  row: number
  col: number
}

function nearest(cols: number[], col: number): number {
  return cols.reduce((best, c) => (Math.abs(c - col) < Math.abs(best - col) ? c : best), cols[0])
}

function vertical(rows: number[][], from: Cell, step: 1 | -1): Cell | null {
  for (let r = from.row + step; r >= 0 && r < rows.length; r += step) {
    if (rows[r].length) return { row: r, col: nearest(rows[r], from.col) }
  }
  return null
}

function sequential(rows: number[][], from: Cell, step: 1 | -1): Cell | null {
  const cols = rows[from.row] ?? []
  const at = cols.indexOf(from.col)
  const inRow = cols[at + step]
  if (at >= 0 && inRow !== undefined) return { row: from.row, col: inRow }
  for (let r = from.row + step; r >= 0 && r < rows.length; r += step) {
    if (rows[r].length) return { row: r, col: step === 1 ? rows[r][0] : rows[r][rows[r].length - 1] }
  }
  return null
}

/**
 * Where the focus goes next, or null when there is nowhere to go (the caller then keeps the focus, or for Tab
 * lets the browser leave the grid).
 * - Enter / Arrow Down: same column one row down (nearest editable column when the row differs); Shift+Enter / Arrow Up go up.
 * - Arrow Left / Right: previous or next editable cell in the row only.
 * - Tab / Shift+Tab: next or previous editable cell, wrapping to the next or previous row.
 */
export function nextCell(rows: number[][], from: Cell, key: NavKey, shift = false): Cell | null {
  switch (key) {
    case 'ArrowDown':
      return vertical(rows, from, 1)
    case 'ArrowUp':
      return vertical(rows, from, -1)
    case 'Enter':
      return vertical(rows, from, shift ? -1 : 1)
    case 'ArrowRight': {
      const cols = rows[from.row] ?? []
      const c = cols[cols.indexOf(from.col) + 1]
      return c === undefined ? null : { row: from.row, col: c }
    }
    case 'ArrowLeft': {
      const cols = rows[from.row] ?? []
      const i = cols.indexOf(from.col)
      return i <= 0 ? null : { row: from.row, col: cols[i - 1] }
    }
    case 'Tab':
      return sequential(rows, from, shift ? -1 : 1)
  }
}

export function isNavKey(key: string): key is NavKey {
  return ['Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(key)
}
