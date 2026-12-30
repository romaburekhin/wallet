import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import type { components } from '@/api/schema'
import { IssueMessage } from '@/components/IssueMessage'
import { selectClass } from '@/components/ui/fields'
import { GroupedNumberInput } from '@/components/ui/GroupedNumberInput'
import { BankSelect } from '@/features/positions/BankSelect'
import { currencyOwner } from '@/features/positions/usePositionEdits'
import { ASSET_CLASS_LABEL, ASSET_CLASS_ORDER, NO_BANK_CLASSES, PRICED_CLASSES, assetClassColor, priceOriginText, type AssetClass } from '@/lib/labels'
import { compareDecimal, decimalAbs, decimalSum, formatMoney, formatNumber, formatPercent, isNegative, isZero } from '@/lib/money'
import { priceSourceUrl } from '@/lib/priceSource'
import { groupedDecimal } from '@/lib/groupedInput'
import { RETURN_PCT_HINT, owedBase } from '@/lib/returnPct'
import { LARGE_CHANGE_ROW, cn } from '@/lib/utils'
import { BondDateCell, DepositDateCell } from './BondDateCell'
import { COL, RETURN_COL, type CellField, cellKey } from './cells'
import { EditableText } from './EditableText'
import { isNavKey, nextCell, type Cell } from './gridNav'
import { DEFAULT_SORT, changeInBase, changeOf, changedFields, compareRows, loadSort, nextSort, saveSort, type Sort, type SortKey, type SortRow } from './gridSort'

type Item = components['schemas']['SnapshotItemRead']
type Issue = components['schemas']['SnapshotIssue']
type Position = components['schemas']['PositionRead']
type Instrument = components['schemas']['InstrumentRead']

/** What the Name, Ticker, Currency and Bank columns need; without it the table shows the plain position name. */
export interface GridMeta {
  positions: Map<number, Position>
  instruments: Map<number, Instrument>
  /** A reopened week keeps the currencies its rows were recorded in: the Currency cell is read-only. */
  reopened?: boolean
  banks: string[]
  currencies: string[]
  onCurrency: (position: Position, ccy: string) => void
  onBank: (position: Position, bank: string | null) => void
  /** Inline edits resolve to an error message (shown under the field) or null. */
  onRenamePosition: (position: Position, name: string) => Promise<string | null>
  onRenameInstrument: (instrument: Instrument, name: string) => Promise<string | null>
  onTicker: (instrument: Instrument, ticker: string) => Promise<string | null>
  /** Renames a bank on every position (404 unknown, 409 collision come back as the message); positions and the draft reload. */
  onRenameBank: (from: string, to: string) => Promise<string | null>
  /** Points the position at an instrument that already exists (the row keeps its quantity and price). */
  onUseExisting: (position: Position, instrument: Instrument) => Promise<string | null>
  /** Sets the position's invest-portfolio flag (the open draft's row follows, a reopened week's too). */
  onInvest: (position: Position, next: boolean) => void
  /** Opens the position's edit dialog (name, class, bank, instrument, comment; archive lives there). */
  onEdit: (position: Position) => void
  /** "Use auto price" on a row whose price was typed by hand: refreshes just that row. */
  onUseAutoPrice: (position: Position) => void
  /** A price refresh is running: the "Use auto price" buttons wait (aria-disabled, so they keep focus). */
  priceBusy: boolean
  /** Positions whose flag is being saved, with the value being saved: shown at once, control disabled until the save ends. */
  investPending: ReadonlyMap<number, boolean>
}

type ColumnId = 'name' | 'counterparty' | 'ticker' | 'matures' | 'bank' | 'ccy' | 'balance' | 'return' | 'qty' | 'price' | 'value' | 'last' | 'change' | 'rub' | 'invest' | 'edit' | 'remove'

const COLUMN_LABEL: Record<ColumnId, string> = {
  name: 'Name',
  counterparty: 'Counterparty',
  ticker: 'Ticker',
  matures: 'Matures',
  bank: 'Bank',
  ccy: 'Currency',
  balance: 'Balance',
  return: 'Return %',
  qty: 'Quantity',
  price: 'Price',
  value: 'Value',
  last: 'Last week',
  change: 'Change',
  rub: 'In RUB',
  invest: 'Invest',
  edit: 'Edit',
  remove: 'Remove',
}

/**
 * Column widths. Every column has an explicit width (no "takes the rest" column), so with `table-fixed w-full` the
 * browser shares any extra room across all columns in proportion to these numbers: Name gets a modest share and the
 * data columns (bank, inputs, value, last week, in RUB) grow with it. Wider screens scale every column up together, and
 * all sections end at the same right edge.
 * Budget: the widest column set (MIXED_COLUMNS, 56.25rem = 900 px, Invest, Edit and Remove included; the share/fund set is 55.25rem, the bank and cash sets are
 * narrower; the bond set has its own BOND_WIDTH and is 56rem) must fit what is left of a 1280 px viewport beside the sidebar when classic scrollbars show (page and grid, about 15 px each).
 * Keep every set at or below that when changing a width or adding a column.
 */
const COLUMN_WIDTH: Record<ColumnId, string> = {
  name: 'w-26',
  counterparty: 'w-24',
  ticker: 'w-20',
  matures: 'w-21',
  bank: 'w-24',
  ccy: 'w-18',
  balance: 'w-24',
  return: 'w-18',
  qty: 'w-19',
  price: 'w-19',
  value: 'w-30',
  last: 'w-22',
  change: 'w-18',
  rub: 'w-24',
  invest: 'w-9',
  edit: 'w-7',
  remove: 'w-7',
}

/**
 * The bond table has one column more (Matures), so it has its own widths: 56rem (896 px, what two classic scrollbars
 * leave at 1280 px), the mixed set with a reclassified balance row too. A mixed deposit section (Matures on top of the
 * widest set) uses them as well, as does a mixed receivable section (Return % on top of the widest set). Everything else keeps the widths above: the plain deposit set fits with them.
 */
const BOND_WIDTH: Partial<Record<ColumnId, string>> = {
  ticker: 'w-18',
  bank: 'w-23',
  ccy: 'w-16',
  balance: 'w-17',
  qty: 'w-17',
  value: 'w-22',
  change: 'w-17',
  rub: 'w-20',
  remove: 'w-9',
}

/**
 * Return % takes its room from the columns before it, so Last week, Change and In RUB stay in line with the Liabilities
 * table right below: these four add up to that table's counterparty, currency and balance.
 */
const RECEIVABLE_WIDTH: Partial<Record<ColumnId, string>> = {
  counterparty: 'w-20',
  ccy: 'w-16',
  balance: 'w-18',
  return: 'w-12',
}

const RIGHT: ColumnId[] = ['balance', 'return', 'qty', 'price', 'value', 'last', 'change', 'rub']

/** The columns a header click sorts by; Invest, Edit and Remove are not data. */
const SORTABLE: ColumnId[] = ['name', 'counterparty', 'ticker', 'matures', 'bank', 'ccy', 'balance', 'return', 'qty', 'price', 'value', 'last', 'change', 'rub']

/**
 * Which columns each asset class gets: only what makes sense for it. The Invest, Edit and Remove columns are added to all.
 * Securities and mixed sections have no Last week column (it would not fit 1280 px beside Change): last week is the muted second
 * line under Value (under the Balance input for a balance row of a mixed section). Balance blocks keep Last week and Change.
 */
const CLASS_COLUMNS: Record<AssetClass, ColumnId[]> = {
  bank_cash: ['name', 'bank', 'ccy', 'balance', 'last', 'change', 'rub'],
  deposit: ['name', 'matures', 'bank', 'ccy', 'balance', 'last', 'change', 'rub'],
  cash: ['name', 'ccy', 'balance', 'last', 'change', 'rub'],
  receivable: ['name', 'counterparty', 'ccy', 'balance', 'return', 'last', 'change', 'rub'],
  liability: ['name', 'counterparty', 'ccy', 'balance', 'last', 'change', 'rub'],
  share: ['name', 'ticker', 'bank', 'ccy', 'qty', 'price', 'value', 'change', 'rub'],
  bond: ['name', 'ticker', 'matures', 'bank', 'ccy', 'qty', 'price', 'value', 'change', 'rub'],
  fund: ['name', 'ticker', 'bank', 'ccy', 'qty', 'price', 'value', 'change', 'rub'],
  crypto: ['name', 'bank', 'ccy', 'qty', 'price', 'value', 'change', 'rub'],
}

const MIXED_COLUMNS: ColumnId[] = ['name', 'bank', 'ccy', 'balance', 'qty', 'price', 'value', 'change', 'rub']

/** Small monospace font, one line: a long ticker is cut with an ellipsis and shows in full on hover. */
const tickerClass = () => 'num font-mono text-xs'

const INPUT = 'num h-9 w-full min-w-0 rounded-[min(var(--radius),0.75rem)] border border-transparent bg-muted/60 px-1.5 text-right hover:border-border focus:bg-card'
const TABLE_TEXT = 'text-[0.8125rem]'
const HEAD = 'sticky z-10 border-b border-border bg-card py-2 pr-2 text-xs font-medium'
const CELL = 'border-t border-border py-1.5 pr-2 align-top'
/**
 * Read-only text sits on the view-mode element, not on the cell, so it is level with the text inside the 36 px inputs
 * (the cell padding is 6 px) and an edit-mode input (also 36 px) does not move the row.
 */
const PAD = 'pt-2'
const LEVEL = 'block pt-2'
/** The same for 12 px monospace (tickers) and for small badges. */
const LEVEL_MONO = 'pt-[0.5625rem]'
const LEVEL_BADGE = 'mt-2.5 inline-block'
const NONE = <span className={cn(LEVEL, 'text-muted-foreground')}>—</span>

/** The id of the origin label under a position's price: the price input points at it with aria-describedby. */
const originId = (positionId: number) => `price-origin-${positionId}`
const returnErrorId = (positionId: number) => `return-error-${positionId}`

/**
 * The small muted label under a price, on one line: where it came from ("MOEX", "last week", "manual"). The full text
 * ("MOEX · Nov 20") is in the tooltip and for screen readers. A price typed by hand on an instrument that has a source
 * offers "Use auto price" as a small icon next to the label. Rows without an origin (imported weeks) show nothing.
 */
function PriceOrigin({
  item,
  position,
  instrument,
  meta,
  snapshotDate,
}: {
  item: Item
  position: Position | undefined
  instrument: Instrument | undefined
  meta: GridMeta | undefined
  snapshotDate: string | undefined
}) {
  const short = priceOriginText(item.price_origin, item.price_date, snapshotDate)
  if (short === null || item.position_id === null) return null
  const full = priceOriginText(item.price_origin, item.price_date, snapshotDate, true)!
  const canUseAuto = item.price_origin === 'manual' && position !== undefined && instrument !== undefined && instrument.price_source !== 'manual'
  const busy = meta?.priceBusy
  // Only while the instrument still has the source the price came from: after a change of source its id belongs to another site.
  const sourceNow = item.price_origin === 'face_value' ? 'moex' : item.price_origin
  const url = instrument && sourceNow === instrument.price_source ? priceSourceUrl(item.price_origin, instrument.external_id) : null
  const label =
    full === short ? (
      short
    ) : (
      <>
        <span aria-hidden>{short}</span>
        <span className="sr-only">{full}</span>
      </>
    )
  return (
    <span className="mt-0.5 flex h-3 min-w-0 items-center justify-end gap-1 text-[11px] leading-none text-muted-foreground">
      <span id={originId(item.position_id)} className="min-w-0 truncate" title={item.price_origin === 'carried' ? `${full}: last week's price, not updated yet` : full}>
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            {label}
          </a>
        ) : (
          label
        )}
      </span>
      {canUseAuto && (
        <button
          type="button"
          aria-label={`Use auto price for ${item.position_name}`}
          aria-disabled={busy || undefined}
          title="Use auto price"
          className="relative inline-flex size-3 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground before:absolute before:-inset-1.5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-disabled:cursor-default aria-disabled:opacity-50"
          onClick={() => !busy && meta?.onUseAutoPrice(position)}
        >
          <RefreshCw className="size-3" aria-hidden />
        </button>
      )}
    </span>
  )
}

/** The server's message for a ticker that is taken: "Instrument or position already exists" (409). */
const DUPLICATE = /already exists/i

/** "Use existing X": a taken ticker may be the same security held on another account; pointing the position at it keeps the row's numbers. */
function UseExisting({ existing, others, onUse }: { existing: Instrument; others: string[]; onUse: () => Promise<string | null> }) {
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  return (
    <span className="flex flex-col gap-1 text-xs font-normal">
      <button
        type="button"
        disabled={pending}
        className="self-start rounded-(--radius) border border-border bg-card px-2 py-1 text-left font-medium hover:bg-muted disabled:opacity-60"
        onClick={async () => {
          setPending(true)
          setError(null)
          const message = await onUse()
          // On success the cell is replaced by the linked instrument's, so there is nothing left to update.
          if (message) {
            setError(message)
            setPending(false)
          }
        }}
      >
        Use existing {existing.ticker}
      </button>
      {others.length > 0 && <span className="text-muted-foreground">Shared with {others.join(', ')}</span>}
      {error && (
        <span role="alert" className="text-negative">
          {error}
        </span>
      )}
    </span>
  )
}

function TickerCell({ instrument, position, meta }: { instrument: Instrument; position: Position | undefined; meta: GridMeta }) {
  return (
    <EditableText
      // A new instrument (after "Use existing") starts from a closed editor.
      key={instrument.id}
      className={cn(tickerClass(), LEVEL_MONO)}
      breakWords={false}
      truncate
      value={instrument.ticker}
      editLabel={`Edit ticker of ${instrument.name}`}
      inputLabel={`${instrument.name}: ticker`}
      emptyMessage="The ticker must not be empty."
      inputClassName="num h-9 px-1"
      onSave={(ticker) => meta.onTicker(instrument, ticker)}
      errorAction={(message, typed) => {
        if (!position || !DUPLICATE.test(message)) return null
        const existing = [...meta.instruments.values()]
          .find((o) => o.id !== instrument.id && o.asset_class === instrument.asset_class && o.ccy === instrument.ccy && o.ticker.toLowerCase() === typed.toLowerCase())
        if (!existing) return null
        const others = [...meta.positions.values()].filter((p) => p.instrument_id === existing.id && p.id !== position.id).map((p) => p.name)
        return <UseExisting existing={existing} others={others} onUse={() => meta.onUseExisting(position, existing)} />
      }}
    />
  )
}

/**
 * This week minus last week in the row's currency, signed and coloured, with the percent under it.
 */
function ChangeCell({ item, before, hasPrevious }: { item: Item; before: Item | undefined; hasPrevious: boolean }) {
  const change = changeOf(item, before, hasPrevious)
  if (change.kind !== 'delta') {
    return <span className={cn(LEVEL, 'text-muted-foreground')}>{change.kind === 'new' ? 'new' : '—'}</span>
  }
  const { delta, percent } = change
  const digits = compareDecimal(decimalAbs(delta), '1000') >= 0 ? 0 : 2
  const tone = isZero(delta) ? 'text-muted-foreground' : isNegative(delta) ? 'text-negative' : 'text-positive'
  const money = formatMoney(delta, item.ccy, { signed: true, digits })
  return (
    <span className={cn('num', LEVEL, 'whitespace-nowrap', tone)}>
      {money}
      {percent !== null && <span className="block text-xs opacity-80">{formatPercent(percent, true)}</span>}
    </span>
  )
}

/** Muted line under the price: last week's price, when last week's row was in the same currency. */
function LastPriceLine({ item, before }: { item: Item; before: Item | undefined }) {
  if (!before?.price || before.ccy !== item.ccy) return null
  return (
    <span className="num mt-0.5 block whitespace-nowrap text-xs text-muted-foreground" data-testid="last-price-line">
      was {formatNumber(before.price, 2)}
    </span>
  )
}

/**
 * Muted single line under Value (or Balance in a mixed section) where there is no Last week column: "was ₽12,345" in whole
 * units; a security's quantity x price is in the tooltip. Nothing when last week has no row for the position.
 */
function LastWeekLine({ before, priced }: { before: Item | undefined; priced: boolean }) {
  if (!before) return null
  const detail = priced && before.qty ? `${formatNumber(before.qty)} x ${formatNumber(before.price ?? '0', 2)}` : undefined
  return (
    <span className="num block whitespace-nowrap text-xs text-muted-foreground" data-testid="last-week-line" title={detail}>
      was {formatMoney(before.value_ccy, before.ccy, { digits: 0 })}
    </span>
  )
}

export interface BalancesGridProps {
  items: Item[]
  /** Previous final snapshot's items by position id (absent when there is no position-level previous). */
  previous?: Map<number, Item>
  meta?: GridMeta
  /** The week's date: a quote more than 3 days older than it shows its date in the origin label. */
  snapshotDate?: string
  /** Quantity x price rows (true) or balance rows (false); decided by the caller from the right class. */
  isPriced: (item: Item) => boolean
  /** Visible hints per cell, e.g. a liability saved as negative. */
  notes: Record<string, string>
  /** Server rejections per position id, already prefixed with the position name. */
  rowErrors: Record<number, string>
  issues: Map<number, Issue[]>
  /** What the user typed, by cell key. */
  texts: Record<string, string>
  /** Cells whose typed text is not saved yet (or failed to save). */
  dirty: ReadonlySet<string>
  errors: Record<string, string>
  classTotals: Map<string, string>
  /** Leaves out the class bar (name and total) of each section: the page above already says what the single class is. */
  hideSectionBar?: boolean
  /** Remembers the column sort under this id (a block's id) in localStorage; without it the sort starts at the default each time. */
  sortId?: string
  onText: (key: string, text: string) => void
  onPasteReject: (key: string, message: string) => void
  onCommit: (positionId: number, field: CellField) => void
  onRemove: (positionId: number) => void
  /** Saves the Return % typed for a receivable. Without it the column is read-only text. */
  onReturnCommit?: (positionId: number) => void
  /** Escape in the Return % cell: back to the saved value. */
  onReturnRevert?: (positionId: number) => void
}

/**
 * The balances: one section per asset class, each with its own sticky header (class name and RUB total) and its own
 * column header row with only the columns that fit the class. Editable like a spreadsheet; keyboard navigation moves
 * through the cells of all sections in reading order.
 * Presentational: parsing, saving and server state live in the caller.
 */
export function BalancesGrid(props: BalancesGridProps) {
  const { items, previous, meta, snapshotDate, isPriced, notes, rowErrors, issues, texts, dirty, errors, classTotals, hideSectionBar, sortId, onText, onPasteReject, onCommit, onRemove, onReturnCommit, onReturnRevert } = props
  const rootRef = useRef<HTMLDivElement>(null)

  /** Securities sort by the name shown (the instrument's), everything else by position name. */
  const sortName = (i: Item) => {
    const p = i.position_id === null ? undefined : meta?.positions.get(i.position_id)
    const ins = p && isPriced(i) && p.instrument_id != null ? meta?.instruments.get(p.instrument_id) : undefined
    return ins?.name ?? i.position_name ?? ''
  }

  const hasPrevious = previous !== undefined && previous.size > 0
  const [sort, setSort] = useState<Sort>(() => loadSort(sortId))
  /**
   * Row order while the focus is inside the grid: row id -> position on screen when the focus came in. A save changes the
   * values a sort looks at, and rows jumping under the cursor (or an input losing its focus in the move) is worse than a
   * stale order, so the order holds until the focus leaves the grid or a header is clicked.
   */
  const [frozen, setFrozen] = useState<ReadonlyMap<number, number> | null>(null)
  const shownOrder = useRef<ReadonlyMap<number, number>>(new Map())
  function sortBy(current: Sort, key: SortKey) {
    const next = nextSort(current, key)
    setFrozen(null)
    setSort(next)
    saveSort(sortId, next)
  }

  const sortRowOf = (i: Item): SortRow => {
    const p = i.position_id === null ? undefined : meta?.positions.get(i.position_id)
    const priced = isPriced(i)
    const ins = p && priced && p.instrument_id != null ? meta?.instruments.get(p.instrument_id) : undefined
    const before = i.position_id === null ? undefined : previous?.get(i.position_id)
    const change = changeOf(i, before, hasPrevious)
    return {
      id: i.id,
      name: sortName(i),
      counterparty: p?.counterparty ?? '',
      ticker: ins?.ticker ?? '',
      matures: (ins ? ins.next_date : p?.maturity_date) ?? null,
      bank: NO_BANK_CLASSES.includes(i.asset_class) ? '' : (p?.institution ?? ''),
      ccy: i.ccy,
      balance: priced ? null : i.value_ccy,
      return: priced ? null : String(i.return_pct),
      qty: priced ? i.qty : null,
      price: priced ? i.price : null,
      value: priced ? i.value_ccy : null,
      last: before?.value_ccy ?? null,
      // Sorted on the row-currency change at this week's rate: rows in different currencies order sensibly, and the
      // order follows the sign shown in the cell (a RUB difference would also carry the FX move).
      change: change.kind === 'delta' && before ? changeInBase(i, change.delta) : null,
      rub: i.value_base,
    }
  }

  /** Each section sorts on its own columns: a remembered sort on a column the section lacks falls back to the default there. */
  const groups = useMemo(
    () =>
      ASSET_CLASS_ORDER.map((cls) => {
        const rows = items.filter((i) => i.asset_class === cls)
        // A row reclassified during the draft is edited the way its position's class says, not the way its group says:
        // such a group gets both the balance and the quantity/price columns.
        const mixed = rows.some((r) => isPriced(r) !== PRICED_CLASSES.includes(cls))
        const base = mixed ? MIXED_COLUMNS : CLASS_COLUMNS[cls]
        // The mixed set has no Ticker: Matures goes where it would follow it, before Bank.
        const withDates = mixed && (cls === 'bond' || cls === 'deposit') ? base.flatMap((c): ColumnId[] => (c === 'bank' ? ['matures', c] : [c])) : base
        const withReturn = mixed && cls === 'receivable' ? withDates.flatMap((c): ColumnId[] => (c === 'balance' ? [c, 'return'] : [c])) : withDates
        const columns: ColumnId[] = [...withReturn, 'invest', 'edit', 'remove']
        const active = columns.includes(sort.key) ? sort : DEFAULT_SORT
        const keyed = new Map(rows.map((r) => [r, sortRowOf(r)]))
        const held = (r: Item) => frozen?.get(r.id) ?? Number.MAX_SAFE_INTEGER
        rows.sort((a, b) => held(a) - held(b) || compareRows(keyed.get(a)!, keyed.get(b)!, active))
        const tight = cls === 'bond' || (mixed && (cls === 'deposit' || cls === 'receivable'))
        const widths = tight ? BOND_WIDTH : cls === 'receivable' ? RECEIVABLE_WIDTH : {}
        return { cls, rows, columns, widths, sort: active }
      }).filter((g) => g.rows.length),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, previous, meta?.positions, meta?.instruments, sort, frozen],
  )
  const flat = useMemo(() => groups.flatMap((g) => g.rows), [groups])
  useEffect(() => {
    shownOrder.current = new Map(flat.map((i, k) => [i.id, k]))
  }, [flat])
  /** A receivable's share can be typed only while its position is still a receivable (the server refuses it otherwise). */
  const returnEditable = (i: Item) =>
    Boolean(onReturnCommit) && i.asset_class === 'receivable' && !isPriced(i) && i.position_id !== null && meta?.positions.get(i.position_id)?.asset_class === 'receivable'
  const navRows = flat.map((i) => (isPriced(i) ? [COL.qty, COL.price] : returnEditable(i) ? [COL.value, RETURN_COL] : [COL.value]))

  function focusCell(c: Cell) {
    rootRef.current?.querySelector<HTMLInputElement>(`[data-cell="${c.row}:${c.col}"]`)?.focus()
  }

  function navigate(e: KeyboardEvent<HTMLInputElement>, row: number, col: number) {
    if (!isNavKey(e.key)) return
    const el = e.currentTarget
    if (e.key === 'ArrowLeft' && !(el.selectionStart === 0 && el.selectionEnd === 0)) return
    if (e.key === 'ArrowRight' && !(el.selectionStart === el.value.length && el.selectionEnd === el.value.length)) return
    const target = nextCell(navRows, { row, col }, e.key, e.shiftKey)
    if (target) {
      e.preventDefault()
      focusCell(target)
    } else if (e.key === 'ArrowRight') {
      // Past the last cell of the row: the row's Invest toggle, else its remove button (so both work from the keyboard).
      const btn = rootRef.current?.querySelector<HTMLElement>(`[data-invest="${row}"]:not(:disabled), [data-edit="${row}"], [data-remove="${row}"]`)
      if (btn) {
        e.preventDefault()
        btn.focus()
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      el.blur()
    }
  }

  function renderReturn(item: Item, rowIndex: number) {
    if (!returnEditable(item)) return <span className={cn('num', LEVEL)}>{item.return_pct}</span>
    const pid = item.position_id!
    const key = cellKey(pid, 'return')
    const error = errors[key]
    return (
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        data-cell={`${rowIndex}:${RETURN_COL}`}
        aria-label={`${item.position_name}: return %`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? returnErrorId(pid) : undefined}
        title={error}
        className={cn(INPUT, dirty.has(key) && !error && 'border-primary/50', error && 'border-negative bg-negative/10')}
        value={texts[key] ?? String(item.return_pct)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => onText(key, e.target.value)}
        onBlur={() => onReturnCommit?.(pid)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onReturnRevert?.(pid)
          } else navigate(e, rowIndex, RETURN_COL)
        }}
      />
    )
  }

  function renderInput(item: Item, rowIndex: number, field: CellField, serverValue: string, describedBy?: string) {
    const key = cellKey(item.position_id!, field)
    const error = errors[key]
    const typed = texts[key]
    const changed = changedFields(item, previous?.get(item.position_id!), hasPrevious).has(field)
    const label = `${item.position_name}: ${field === 'qty' ? 'quantity' : field === 'price' ? 'price' : 'balance'}`
    return (
      <>
        <GroupedNumberInput
          data-cell={`${rowIndex}:${COL[field]}`}
          aria-label={label}
          aria-describedby={describedBy}
          data-price-input={field === 'price' ? item.position_id : undefined}
          data-changed={changed || undefined}
          aria-invalid={error ? true : undefined}
          title={error}
          className={cn(
            INPUT,
            changed && 'font-medium ring-1 ring-primary/40',
            dirty.has(key) && !error && 'border-primary/50',
            error && 'border-negative bg-negative/10',
          )}
          value={typed ?? groupedDecimal(serverValue)}
          onFocus={(e) => e.currentTarget.select()}
          onValueChange={(text) => onText(key, text)}
          onPasteReject={(message) => onPasteReject(key, message)}
          onBlur={() => onCommit(item.position_id!, field)}
          onKeyDown={(e) => navigate(e, rowIndex, COL[field])}
        />
        {notes[key] && <span className="mt-0.5 block text-xs text-muted-foreground">{notes[key]}</span>}
      </>
    )
  }

  let rowIndex = -1
  return (
    // Scrolls vertically inside its own box so the sticky section headers have something to stick to. It does not need
    // to scroll sideways at a 1280 px viewport, even with classic scrollbars: see the width budget at COLUMN_WIDTH.
    <div
      ref={rootRef}
      className="max-h-[75vh] scroll-pt-24 overflow-auto"
      data-testid="balances-scroll"
      onFocus={() => setFrozen((f) => f ?? shownOrder.current)}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) setFrozen(null)
      }}
    >
      {groups.map((g) => {
        const columns = g.columns
        const total = classTotals.get(g.cls)
        // Receivables only: the full amount owed, shown when the server's (expected) total is less than it.
        const owed = g.cls === 'receivable' ? decimalSum(g.rows.map(owedBase)) : undefined
        return (
          <section key={g.cls} aria-label={ASSET_CLASS_LABEL[g.cls]} className="mb-6 last:mb-0">
            <table className={cn('w-full table-fixed border-separate border-spacing-0', TABLE_TEXT)} aria-label={`${ASSET_CLASS_LABEL[g.cls]} balances`}>
              <colgroup>
                {columns.map((c) => (
                  <col key={c} className={g.widths[c] ?? COLUMN_WIDTH[c]} />
                ))}
              </colgroup>
              <thead>
                {/* The sticky section bar is the table's first row, so the total shares its columns: it spans the two columns before
                    Invest (Change and In RUB) and is right-aligned with
                    the cell padding of In RUB, which puts it over In RUB at any width. */}
                {!hideSectionBar && (
                <tr>
                  <td colSpan={columns.length - 5} className="sticky top-0 z-20 h-11 bg-card p-0">
                    <div className="flex min-w-0 items-center gap-3">
                      <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold">
                        <span className="size-3 shrink-0 rounded-sm" style={{ background: assetClassColor(g.cls) }} aria-hidden />
                        {ASSET_CLASS_LABEL[g.cls]}
                      </h3>
                      {total && owed && compareDecimal(total, owed) < 0 && (
                        <span data-testid="owed-total" className="num text-sm whitespace-nowrap text-muted-foreground">
                          {formatMoney(owed, 'RUB', { digits: 0 })} owed
                        </span>
                      )}
                    </div>
                  </td>
                  <td colSpan={2} className="sticky top-0 z-20 h-11 bg-card p-0 pr-2 text-right">
                    {total && (
                      <span data-testid={`group-total-${g.cls}`} className={cn('num text-base font-semibold whitespace-nowrap', isNegative(total) && 'text-negative')}>
                        {formatMoney(total, 'RUB', { digits: 0 })}
                      </span>
                    )}
                  </td>
                  <td colSpan={3} className="sticky top-0 z-20 h-11 bg-card p-0" />
                </tr>
                )}
                <tr className="text-left text-muted-foreground">
                  {columns.map((c) => {
                    const active = g.sort.key === c
                    return (
                      <th
                        key={c}
                        scope="col"
                        aria-sort={active ? (g.sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                        title={c === 'invest' ? 'Counts towards the investment portfolio' : c === 'return' ? RETURN_PCT_HINT : c === 'rub' || c === 'change' ? 'Compared in RUB' : ['balance', 'value', 'last'].includes(c) ? "Compared in the row's currency" : undefined}
                        className={cn(HEAD, hideSectionBar ? 'top-0' : 'top-11', RIGHT.includes(c) && 'text-right', (c === 'invest' || c === 'edit') && 'px-0 text-center')}
                      >
                        {c === 'remove' || c === 'edit' ? (
                          <span className="sr-only">{COLUMN_LABEL[c]}</span>
                        ) : SORTABLE.includes(c) ? (
                          <button
                            type="button"
                            onClick={() => sortBy(g.sort, c as SortKey)}
                            className={cn('inline-flex max-w-full cursor-pointer items-center gap-0.5 rounded-sm text-left hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring', RIGHT.includes(c) && 'flex-row-reverse text-right', active && 'text-foreground')}
                          >
                            <span>{COLUMN_LABEL[c]}</span>
                            {active && (g.sort.dir === 'asc' ? <ArrowUp className="size-3 shrink-0" aria-hidden /> : <ArrowDown className="size-3 shrink-0" aria-hidden />)}
                          </button>
                        ) : (
                          COLUMN_LABEL[c]
                        )}
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {g.rows.map((item) => {
                  rowIndex += 1
                  const ri = rowIndex
                  const rowIssues = issues.get(item.position_id ?? -1) ?? []
                  const largeChange = rowIssues.some((i) => i.code === 'large_change')
                  const problems = rowIssues.filter((i) => i.code !== 'large_change')
                  const before = item.position_id !== null ? previous?.get(item.position_id) : undefined
                  const priced = isPriced(item)
                  const rowError = item.position_id !== null ? rowErrors[item.position_id] : undefined
                  const returnError = item.position_id !== null ? errors[cellKey(item.position_id, 'return')] : undefined
                  const position = item.position_id !== null ? meta?.positions.get(item.position_id) : undefined
                  const instrument = position && priced && position.instrument_id != null ? meta?.instruments.get(position.instrument_id) : undefined
                  const owner = position && meta ? currencyOwner(position, meta.instruments) : undefined

                  const cells: Record<ColumnId, () => ReactNode> = {
                    name: () => (
                      <>
                        <div className={cn('flex items-start gap-2 font-medium', largeChange && problems.length > 0 && cn('rounded-sm', LARGE_CHANGE_ROW))}>
                          {meta && instrument ? (
                            <EditableText
                              value={instrument.name}
                              editLabel={`Rename ${instrument.name}`}
                              inputLabel={`${instrument.name}: name`}
                              emptyMessage="The name must not be empty."
                              className={PAD}
                              inputClassName="h-9"
                              onSave={(name) => meta.onRenameInstrument(instrument, name)}
                            />
                          ) : meta && position ? (
                            <EditableText
                              value={position.name}
                              editLabel={`Rename ${position.name}`}
                              inputLabel={`${position.name}: name`}
                              emptyMessage="The name must not be empty."
                              className={PAD}
                              inputClassName="h-9"
                              onSave={(name) => meta.onRenamePosition(position, name)}
                            />
                          ) : (
                            <span className={cn(LEVEL, 'break-words')}>{instrument?.name ?? item.position_name}</span>
                          )}
                          {problems.length > 0 && (
                            <span className="mt-2.5 shrink-0 text-negative" data-testid="row-issue">
                              <AlertTriangle className="size-4" aria-hidden />
                              <span className="sr-only">{problems.map((i) => i.message).join(' ')}</span>
                            </span>
                          )}
                          {largeChange && (
                            <span className="mt-2.5 shrink-0 text-muted-foreground">
                              <ArrowUpDown className="size-4" aria-hidden />
                              <span className="sr-only" data-testid="row-large-change">
                                Large change. {rowIssues.filter((i) => i.code === 'large_change').map((i) => i.message).join(' ')}
                              </span>
                            </span>
                          )}
                        </div>
                        {/* The position's own name, only when it says something the instrument's name does not. */}
                        {instrument && position && position.name !== instrument.name && (
                          <p className="text-xs break-words text-muted-foreground">{position.name}</p>
                        )}
                        {rowError && (
                          <p role="alert" className="mt-1 text-xs text-negative">
                            {rowError}
                          </p>
                        )}
                        {returnError && (
                          <p id={returnErrorId(item.position_id!)} role="alert" className="mt-1 text-xs text-negative">
                            {returnError}
                          </p>
                        )}
                        {rowIssues.length > 0 && (
                          <div
                            role="tooltip"
                            className="pointer-events-none absolute top-full left-0 z-30 hidden max-w-sm rounded-(--radius) bg-foreground px-3 py-2 text-xs text-background shadow-(--shadow-card) group-focus-within:block group-hover:block"
                          >
                            {rowIssues.map((i) => (
                              <p key={`${i.code}-${i.message}`}>
                                <IssueMessage text={i.message} />
                              </p>
                            ))}
                          </div>
                        )}
                      </>
                    ),
                    counterparty: () => <span className={cn(LEVEL, 'break-words text-muted-foreground')} title={position?.counterparty ?? undefined}>{position?.counterparty || '—'}</span>,
                    ticker: () =>
                      meta && instrument ? (
                        <TickerCell instrument={instrument} position={position} meta={meta} />
                      ) : instrument ? (
                        <span className={cn(tickerClass(), LEVEL_MONO, 'block truncate')} title={instrument.ticker}>{instrument.ticker}</span>
                      ) : (
                        NONE
                      ),
                    matures: () => (instrument ? <BondDateCell bond={instrument} /> : <DepositDateCell date={position?.maturity_date} />),
                    bank: () =>
                      meta && position && !NO_BANK_CLASSES.includes(item.asset_class) ? (
                        <BankSelect
                          compact
                          label={`${item.position_name}: bank`}
                          value={position.institution ?? null}
                          banks={meta.banks}
                          onChange={(bank) => meta.onBank(position, bank)}
                          onRename={meta.onRenameBank}
                        />
                      ) : (
                        NONE
                      ),
                    ccy: () =>
                      meta?.reopened && position ? (
                        <span
                          className={cn(LEVEL_BADGE, 'rounded-sm bg-muted px-1.5 text-xs text-muted-foreground')}
                          title="Past weeks keep their currency; edit the position to change it from the next week"
                        >
                          {item.ccy}
                        </span>
                      ) : meta && position && owner ? (
                        <select
                          aria-label={`${item.position_name}: currency`}
                          disabled={owner.kind === 'locked'}
                          className={cn(selectClass, 'h-9 w-full max-w-20 pr-4.5 pl-1.5 text-xs [--select-arrow-gap:0.4375rem]')}
                          value={item.ccy}
                          onChange={(e) => meta.onCurrency(position, e.target.value)}
                        >
                          {(meta.currencies.includes(item.ccy) ? meta.currencies : [item.ccy, ...meta.currencies]).map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className={cn(LEVEL_BADGE, 'rounded-sm bg-muted px-1.5 text-xs text-muted-foreground')}>{item.ccy}</span>
                      ),
                    balance: () =>
                      priced ? (
                        NONE
                      ) : item.position_id === null ? (
                        <span className={cn('num', LEVEL, isNegative(item.value_ccy) && 'text-negative')}>{formatMoney(item.value_ccy, item.ccy)}</span>
                      ) : (
                        <>
                          {renderInput(item, ri, 'value', item.value_ccy)}
                          {!columns.includes('last') && <LastWeekLine before={before} priced={false} />}
                        </>
                      ),
                    return: () => (priced ? NONE : renderReturn(item, ri)),
                    qty: () => (priced && item.position_id !== null ? renderInput(item, ri, 'qty', item.qty ?? '0') : NONE),
                    price: () =>
                      priced && item.position_id !== null ? (
                        <>
                          {renderInput(item, ri, 'price', item.price ?? '0', item.price_origin !== null ? originId(item.position_id) : undefined)}
                          <PriceOrigin item={item} position={position} instrument={instrument} meta={meta} snapshotDate={snapshotDate} />
                          {!columns.includes('last') && <LastPriceLine item={item} before={before} />}
                        </>
                      ) : (
                        NONE
                      ),
                    // Quantity x price in the instrument's currency, computed by the server: read-only.
                    value: () =>
                      priced ? (
                        <>
                          <span className={cn('num', LEVEL, isNegative(item.value_ccy) && 'text-negative')}>{formatMoney(item.value_ccy, item.ccy)}</span>
                          {!columns.includes('last') && <LastWeekLine before={before} priced />}
                        </>
                      ) : (
                        NONE
                      ),
                    last: () => (
                      <span className={cn('num', LEVEL, 'text-muted-foreground')}>
                        {before ? (
                          <>
                            {formatMoney(before.value_ccy, before.ccy)}
                            {priced && before.qty && (
                              <span className="block text-xs">
                                {formatNumber(before.qty)} x {formatNumber(before.price ?? '0', 2)}
                              </span>
                            )}
                          </>
                        ) : (
                          '—'
                        )}
                      </span>
                    ),
                    change: () => <ChangeCell item={item} before={before} hasPrevious={hasPrevious} />,
                    rub: () => (
                      <>
                        <span className={cn('num', LEVEL, 'font-medium', isNegative(item.value_base) && 'text-negative')}>{formatMoney(item.value_base, 'RUB', { digits: 0 })}</span>
                        {item.return_pct < 100 && (
                          <span className="num block whitespace-nowrap text-xs text-muted-foreground" data-testid="owed-line">
                            of {formatMoney(owedBase(item), 'RUB', { digits: 0 })}
                          </span>
                        )}
                      </>
                    ),
                    invest: () => {
                      if (item.position_id === null) return null
                      const pending = meta?.investPending.get(item.position_id)
                      const locked = !meta || !position
                      return (
                        <span className="flex h-9 items-center justify-center">
                          <input
                            type="checkbox"
                            data-invest={ri}
                            aria-label={`Counts towards the investment portfolio: ${item.position_name}`}
                            title="Counts towards the investment portfolio"
                            checked={pending ?? item.in_invest_portfolio}
                            // Saving keeps the control focusable (aria-disabled); a native disabled would drop the keyboard focus.
                            disabled={locked}
                            aria-disabled={pending !== undefined || undefined}
                            onChange={(e) => pending === undefined && position && meta?.onInvest(position, e.target.checked)}
                            onKeyDown={(e) => {
                              if (e.key === 'ArrowLeft') {
                                e.preventDefault()
                                const cols = navRows[ri]
                                focusCell({ row: ri, col: cols[cols.length - 1] })
                              } else if (e.key === 'ArrowRight') {
                                const btn = rootRef.current?.querySelector<HTMLButtonElement>(`[data-edit="${ri}"]`)
                                if (btn) {
                                  e.preventDefault()
                                  btn.focus()
                                }
                              }
                            }}
                            className="size-4 cursor-pointer accent-primary disabled:cursor-default"
                          />
                        </span>
                      )
                    },
                    edit: () =>
                      position && meta ? (
                        <button
                          type="button"
                          data-edit={ri}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft') {
                              e.preventDefault()
                              const cols = navRows[ri]
                              const toggle = rootRef.current?.querySelector<HTMLElement>(`[data-invest="${ri}"]:not(:disabled)`)
                              if (toggle) toggle.focus()
                              else focusCell({ row: ri, col: cols[cols.length - 1] })
                            } else if (e.key === 'ArrowRight') {
                              const btn = rootRef.current?.querySelector<HTMLButtonElement>(`[data-remove="${ri}"]`)
                              if (btn) {
                                e.preventDefault()
                                btn.focus()
                              }
                            }
                          }}
                          aria-label={`Edit ${item.position_name}`}
                          title="Edit position"
                          onClick={() => meta.onEdit(position)}
                          className="grid size-7 place-items-center rounded-(--radius) text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Pencil className="size-4" aria-hidden />
                        </button>
                      ) : null,
                    remove: () =>
                      item.position_id !== null ? (
                        <button
                          type="button"
                          data-remove={ri}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft') {
                              e.preventDefault()
                              const cols = navRows[ri]
                              const toggle =
                                rootRef.current?.querySelector<HTMLElement>(`[data-edit="${ri}"]`) ?? rootRef.current?.querySelector<HTMLElement>(`[data-invest="${ri}"]:not(:disabled)`)
                              if (toggle) toggle.focus()
                              else focusCell({ row: ri, col: cols[cols.length - 1] })
                            }
                          }}
                          aria-label={`Remove ${item.position_name} from this snapshot`}
                          title="Remove from this snapshot (sold or closed)"
                          onClick={() => onRemove(item.position_id!)}
                          className={cn('grid size-7 place-items-center rounded-(--radius) text-muted-foreground hover:bg-muted hover:text-negative', g.cls === 'bond' ? 'mx-auto' : 'ml-auto')}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </button>
                      ) : null,
                  }
                  return (
                    <tr
                      key={item.id}
                      className={cn('group relative', !(largeChange && problems.length === 0 && !rowError && !returnError) && 'hover:bg-muted/40 focus-within:bg-muted/40', problems.length > 0 || rowError || returnError ? 'bg-negative/10' : largeChange && LARGE_CHANGE_ROW)}
                    >
                      {columns.map((c) => (
                        <td
                          key={c}
                          className={cn(CELL, c === 'name' && 'relative', (c === 'ticker' || c === 'counterparty') && 'overflow-hidden', RIGHT.includes(c) && 'text-right', c === 'invest' && 'px-0', c === 'edit' && 'px-0 text-center', c === 'remove' && (g.cls === 'bond' ? 'px-0' : 'pr-0 text-right'))}
                        >
                          {cells[c]()}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>
        )
      })}
    </div>
  )
}
