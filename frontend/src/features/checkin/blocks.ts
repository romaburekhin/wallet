import type { AssetClass } from '@/lib/labels'

/** One check-in step that edits balances: a group of asset classes. */
export interface Block {
  /** The `?step=` id. */
  id: 'cash' | 'deposits' | 'debts' | 'shares' | 'bonds' | 'funds' | 'crypto'
  /** Page heading. */
  title: string
  /** Short label in the stepper. */
  label: string
  classes: readonly AssetClass[]
  /** Shows the "Refresh prices" button. */
  priced: boolean
}

export const BLOCKS: readonly Block[] = [
  { id: 'cash', title: 'Bank accounts & Cash', label: 'Bank & Cash', classes: ['bank_cash', 'cash'], priced: false },
  { id: 'deposits', title: 'Deposits', label: 'Deposits', classes: ['deposit'], priced: false },
  { id: 'debts', title: 'Receivables & Liabilities', label: 'Receivables', classes: ['receivable', 'liability'], priced: false },
  { id: 'shares', title: 'Shares', label: 'Shares', classes: ['share'], priced: true },
  { id: 'bonds', title: 'Bonds', label: 'Bonds', classes: ['bond'], priced: true },
  { id: 'funds', title: 'Funds', label: 'Funds', classes: ['fund'], priced: true },
  { id: 'crypto', title: 'Crypto', label: 'Crypto', classes: ['crypto'], priced: true },
]

export type BlockId = Block['id']
