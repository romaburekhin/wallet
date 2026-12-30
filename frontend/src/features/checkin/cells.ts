export type CellField = 'qty' | 'price' | 'value'

/** Column ids used for keyboard navigation: quantity, price, balance. */
export const COL: Record<CellField, number> = { qty: 0, price: 1, value: 2 }

/** The Return % cell is not a balance field (it saves to the position): its own key, and last in a row's navigation. */
export const RETURN_COL = 3

export const cellKey = (positionId: number, field: CellField | 'return') => `${positionId}:${field}`
