export type CellField = 'qty' | 'price' | 'value'

/** Column ids used for keyboard navigation: quantity, price, balance. */
export const COL: Record<CellField, number> = { qty: 0, price: 1, value: 2 }

export const cellKey = (positionId: number, field: CellField) => `${positionId}:${field}`
