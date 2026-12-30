import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArchiveRestore, Plus, RefreshCw } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { qk, renameInstitution, updateInstrument, updatePosition, useCurrencies, useInstruments, usePositions } from '@/api/hooks'
import type { components } from '@/api/schema'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ASSET_CLASS_LABEL, PRICED_CLASSES } from '@/lib/labels'
import { decimalAbs, decimalSub, decimalSum, formatMoney, formatPercent, isFlat, isNegative, isZero, percentOf } from '@/lib/money'
import { knownBanks } from '@/lib/banks'
import { cn } from '@/lib/utils'
import { PositionDialog } from '@/features/positions/PositionForm'
import { usePositionEdits } from '@/features/positions/usePositionEdits'
import { BalancesGrid, type GridMeta } from './BalancesGrid'
import { BLOCKS, type Block } from './blocks'
import { StepLinks } from './StepLinks'
import type { useBalancesEditor } from './useBalancesEditor'
import { groupUnpriced, type UnpricedRow } from './refreshReport'
import { UnpricedReport } from './UnpricedReport'

type Detail = components['schemas']['SnapshotDetail']
type Item = components['schemas']['SnapshotItemRead']
type Position = components['schemas']['PositionRead']
type PriceRefreshRow = components['schemas']['PriceRefreshRow']
type Editor = ReturnType<typeof useBalancesEditor>

/** The block total's change vs last week: "+₽12,345 (+1.2%)"; no percent when last week's total was zero. */
function BlockChange({ now, before, title }: { now: string; before: string; title: string }) {
  const delta = decimalSub(now, before)
  const label = `${title} change vs last week`
  if (isFlat(delta)) {
    return (
      <p className="text-sm text-muted-foreground" aria-label={label}>
        No change
      </p>
    )
  }
  const pct = isZero(before) ? undefined : percentOf(delta, decimalAbs(before))
  return (
    <p className={cn('num text-sm', isNegative(delta) ? 'text-negative' : 'text-positive')} aria-label={label}>
      {formatMoney(delta, 'RUB', { digits: 0, signed: true })}
      {pct && <span className="ml-1">({formatPercent(pct, true)})</span>}
    </p>
  )
}

function SaveIndicator({ editor }: { editor: Editor }) {
  const { status, dirty } = editor
  if (status.phase === 'error') {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-3 text-negative">
        <span>
          {status.retryable ? `Could not save: ${status.message}. What you typed is kept.` : status.message}
        </span>
        {status.retryable && (
          <Button size="sm" variant="outline" onClick={() => void editor.saveNow()}>
            Try again
          </Button>
        )}
      </p>
    )
  }
  const text =
    status.phase === 'saving'
      ? 'Saving…'
      : dirty.size > 0
        ? 'Unsaved changes'
        : status.phase === 'saved'
          ? 'All changes saved'
          : 'Edits save automatically'
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {text}
    </p>
  )
}

const blockOfClass = (c: Block['classes'][number]) => BLOCKS.find((b) => b.classes.includes(c))

const NOT_REFRESHED = 'Prices were not refreshed: save or fix the highlighted rows first.'

/** "Updated 4 · kept 2 typed by hand · 3 without a source · 1 failed": zero parts are left out. */
function refreshSummary(rows: PriceRefreshRow[]): string {
  if (rows.length === 0) return 'No prices to refresh'
  const count = (status: PriceRefreshRow['status']) => rows.filter((r) => r.status === status).length
  const updated = count('updated')
  const failed = count('failed')
  const parts = [
    // "up to date" only when nothing went wrong; with a failure the line says what happened instead.
    updated > 0 ? `Updated ${updated}` : count('unchanged') > 0 ? (failed > 0 ? 'Nothing changed' : 'Prices are up to date') : '',
    count('skipped_manual') > 0 ? `kept ${count('skipped_manual')} typed by hand` : '',
    count('no_source') > 0 ? `${count('no_source')} without a source` : '',
    failed > 0 ? `${failed} failed` : '',
  ].filter((p) => p !== '')
  const text = parts.join(' · ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** "Restore archived": a button with a small list of the archived positions; picking one restores it into this week. */
function RestoreArchived({ archived, onRestore }: { archived: Position[]; onRestore: (p: Position) => void }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  if (archived.length === 0) return null
  return (
    <div ref={root} className="relative">
      <Button variant="outline" size="sm" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen((o) => !o)}>
        <ArchiveRestore className="size-4" aria-hidden />
        Restore archived
      </Button>
      {open && (
        <ul
          id={listId}
          aria-label="Archived positions"
          className="absolute top-full right-0 z-30 mt-1 flex max-h-72 w-64 flex-col overflow-y-auto rounded-(--radius) bg-card p-1 shadow-(--shadow-card) ring-1 ring-border"
        >
          {archived.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                aria-label={`Restore ${p.name}`}
                className="flex w-full items-baseline justify-between gap-3 rounded-(--radius) px-3 py-2 text-left text-sm hover:bg-muted"
                onClick={() => {
                  setOpen(false)
                  onRestore(p)
                }}
              >
                <span className="font-medium">{p.name}</span>
                <span className="text-muted-foreground">{p.ccy}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function BalancesStep({
  block,
  nextLabel,
  fixSteps,
  onGoStep,
  draft,
  previous,
  positions,
  isPriced,
  editor,
  onBack,
  onNext,
}: {
  /** The part of the balances this step shows. The same instance serves every block step, so typed edits and banners carry over. */
  block: Block
  /** Text of the Next button. */
  nextLabel: string
  /** The block steps with edits that need fixing (this one included), and how to go there. */
  fixSteps: { id: string; label: string }[]
  onGoStep: (id: string) => void
  draft: Detail
  previous: Detail | undefined
  /** Undefined until loaded: missing positions cannot be added before their class is known. */
  positions: Position[] | undefined
  isPriced: (item: Item) => boolean
  editor: Editor
  onBack: () => void
  onNext: () => void
}) {
  const previousItems = useMemo(() => {
    const m = new Map<number, Item>()
    for (const it of previous?.items ?? []) if (it.position_id !== null) m.set(it.position_id, it)
    return m
  }, [previous])
  const issuesByPosition = useMemo(() => {
    const m = new Map<number, components['schemas']['SnapshotIssue'][]>()
    for (const i of draft.issues) {
      if (i.position_id === null) continue
      m.set(i.position_id, [...(m.get(i.position_id) ?? []), i])
    }
    return m
  }, [draft.issues])
  const classTotals = useMemo(() => new Map(draft.by_asset_class.map((c) => [c.asset_class as string, c.value_base])), [draft.by_asset_class])
  const blockItems = useMemo(() => draft.items.filter((i) => block.classes.includes(i.asset_class)), [draft.items, block.classes])
  const blockTotal = useMemo(() => decimalSum(block.classes.map((c) => classTotals.get(c) ?? '0')), [block.classes, classTotals])
  const previousTotal = useMemo(() => {
    if (!previous) return undefined
    const totals = new Map(previous.by_asset_class.map((c) => [c.asset_class as string, c.value_base]))
    return decimalSum(block.classes.map((c) => totals.get(c) ?? '0'))
  }, [previous, block.classes])

  const legacyPrevious = previous !== undefined && previousItems.size === 0
  const rowErrorList = Object.values(editor.rowErrors)

  const instruments = useInstruments()
  const currencies = useCurrencies()
  const instrumentById = useMemo(() => new Map((instruments.data ?? []).map((i) => [i.id, i])), [instruments.data])
  const edits = usePositionEdits(editor.runChange, instrumentById)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<Position | null>(null)
  const allPositions = usePositions({ includeArchived: true })
  const archived = useMemo(
    () => (allPositions.data ?? []).filter((p) => !p.is_active && block.classes.includes(p.asset_class)),
    [allPositions.data, block.classes],
  )
  const positionById = new Map<number, Position>((positions ?? []).map((p) => [p.id, p]))
  // A missing position's class comes from the position itself; until the positions load it cannot be placed in a block.
  const missing = draft.issues.filter((i) => {
    if (i.code !== 'missing_position' || i.position_id === null) return false
    const p = positionById.get(i.position_id)
    return p !== undefined && block.classes.includes(p.asset_class)
  })
  const addButton = useRef<HTMLButtonElement>(null)
  const refocusAdd = useRef(false)
  // After an archive the pencil that opened the dialog is gone: keyboard focus goes to "Add position", not to the page.
  useEffect(() => {
    if (editing === null && refocusAdd.current) {
      refocusAdd.current = false
      addButton.current?.focus()
    }
  }, [editing])
  const qc = useQueryClient()
  // A row that leaves this block (an edited class, or an added position of another class) is reported with a link to its step.
  const [moved, setMoved] = useState<{ verb: 'Moved' | 'Added'; name: string; target: Block } | null>(null)
  // The line belongs to the step it appeared on and goes when the step changes.
  const [movedBlock, setMovedBlock] = useState(block.id)
  if (movedBlock !== block.id) {
    setMovedBlock(block.id)
    setMoved(null)
  }
  /** Once the change is saved: reads the row's class from the reloaded draft and says where it went, if not here. */
  function announceMove(positionId: number, name: string, verb: 'Moved' | 'Added') {
    const cls = qc.getQueryData<Detail>(qk.snapshot(draft.id))?.items.find((i) => i.position_id === positionId)?.asset_class
    const target = cls ? blockOfClass(cls) : undefined
    setMoved(target && target.id !== block.id ? { verb, name, target } : null)
  }
  const [refreshing, setRefreshing] = useState(false)
  const refreshGuard = useRef(false) // the guard against a second click; the state is only for drawing
  const [refreshed, setRefreshed] = useState<PriceRefreshRow[]>([])
  const [summaryState, setSummary] = useState({ blockId: block.id, text: '' })
  // The result of a refresh belongs to the step it was started on: another step starts clean.
  const summary = summaryState.blockId === block.id ? summaryState.text : ''

  /**
   * Through the editor's queue, so what is typed is saved (and becomes "manual") before the prices come in. A run for some
   * rows only ("Use auto price") replaces just those rows in the summary. The summary is cleared first and set after the run,
   * so a repeated identical summary is announced again.
   */
  async function refreshPrices(positionIds?: number[]) {
    if (refreshGuard.current) return
    refreshGuard.current = true
    setRefreshing(true)
    const blockId = block.id
    const setText = (text: string) => setSummary({ blockId, text })
    setText('')
    try {
      const result = await editor.refreshPrices(positionIds)
      if (result === 'unsaved') {
        setRefreshed([])
        setText(NOT_REFRESHED)
      } else if (result) {
        const rows = [...(positionIds ? refreshed.filter((r) => !positionIds.includes(r.position_id)) : []), ...result.rows]
        setRefreshed(rows)
        setText(refreshSummary(rows))
        // The "Use auto price" button is gone now: the keyboard goes on from the row's price.
        const row = positionIds?.length === 1 ? result.rows.find((r) => r.position_id === positionIds[0]) : undefined
        if (row && (row.status === 'updated' || row.status === 'unchanged')) {
          requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-price-input="${row.position_id}"]`)?.focus())
        }
      }
    } finally {
      refreshGuard.current = false
      setRefreshing(false)
    }
  }
  // A row whose price was then typed by hand no longer waits for a price.
  const unpriced = refreshed.filter(
    (r): r is PriceRefreshRow & UnpricedRow => (r.status === 'failed' || r.status === 'no_source') && draft.items.find((i) => i.position_id === r.position_id)?.price_origin !== 'manual',
  )
  // A refresh covers every security of the draft: a row from another step is named with its class.
  const nameOf = (positionId: number) => {
    const item = draft.items.find((i) => i.position_id === positionId)
    const name = item?.position_name ?? `Position ${positionId}`
    return item && !block.classes.includes(item.asset_class) ? `${name} (${ASSET_CLASS_LABEL[item.asset_class]})` : name
  }
  // Flags being saved, shown at once. An entry is dropped when its save ends, so a failed save shows the old value again.
  const [investPending, setInvestPending] = useState<ReadonlyMap<number, boolean>>(new Map())
  const investBusy = useRef(new Set<number>()) // the guard against a second click; the state above is only for drawing

  /** Through the editor's queue: typed numbers go first, then the PATCH, then the draft, the positions and the plans reload. */
  async function setInvest(position: Position, next: boolean) {
    if (investBusy.current.has(position.id)) return
    investBusy.current.add(position.id)
    setInvestPending((m) => new Map(m).set(position.id, next))
    try {
      await editor.runChange(async () => {
        try {
          await updatePosition(position.id, { in_invest_portfolio: next })
        } catch (e) {
          throw new Error(`Could not change the investment flag of ${position.name}: ${e instanceof Error ? e.message : 'unknown error'}`)
        }
        await qc.invalidateQueries({ queryKey: qk.plans })
      }, `The investment flag of ${position.name} was saved, but the week could not be reloaded`)
    } finally {
      investBusy.current.delete(position.id)
      setInvestPending((m) => {
        const rest = new Map(m)
        rest.delete(position.id)
        return rest
      })
    }
  }

  /**
   * Archives a position through the editor's queue. In a reopened week only the position changes and the row stays (the
   * recorded week is not rewritten); in a new week's draft the row goes too, with an Undo like the trash button.
   */
  function archivePosition(p: Position) {
    return editor.archiveRow(p.id, p.name, () => updatePosition(p.id, { is_active: false }), !draft.reopened)
  }

  /**
   * Reactivates the position. A row the draft already has is left alone (it keeps its numbers); otherwise the position gets
   * one the way a new position does, seeded from last week's row when there is one, else zero.
   */
  async function restorePosition(p: Position) {
    // A banner Undo for this position would overwrite what is typed into its new row.
    if (editor.removed?.item.position_id === p.id) editor.dismissRemoved()
    const ok = await editor.runChange(async () => {
      try {
        await updatePosition(p.id, { is_active: true })
      } catch (e) {
        throw new Error(`Could not restore ${p.name}: ${e instanceof Error ? e.message : 'unknown error'}`)
      }
    })
    if (ok && !draft.items.some((i) => i.position_id === p.id)) {
      await editor.addPosition(p.id, PRICED_CLASSES.includes(p.asset_class), previousItems.get(p.id))
    }
  }

  const meta: GridMeta | undefined = positions
    ? {
        positions: positionById,
        reopened: draft.reopened,
        instruments: instrumentById,
        banks: knownBanks(positions),
        currencies: (currencies.data ?? []).map((c) => c.code),
        onCurrency: edits.requestCurrency,
        onBank: edits.requestBank,
        onRenamePosition: (p, name) => editor.renameInline(() => updatePosition(p.id, { name })),
        onRenameInstrument: (i, name) => editor.renameInline(() => updateInstrument(i.id, { name })),
        onTicker: (i, ticker) => editor.renameInline(() => updateInstrument(i.id, { ticker })),
        onRenameBank: (from, to) => editor.renameInline(() => renameInstitution({ from_name: from, to_name: to })),
        onUseExisting: (p, instrument) => editor.renameInline(() => updatePosition(p.id, { instrument_id: instrument.id })),
        onEdit: setEditing,
        onUseAutoPrice: (p) => void refreshPrices([p.id]),
        priceBusy: refreshing,
        onInvest: (p, next) => void setInvest(p, next),
        investPending,
      }
    : undefined

  return (
    <div className="flex flex-col gap-(--gap)">
      <Card className="flex flex-col gap-4 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h2 tabIndex={-1} data-step-heading className="text-2xl focus:outline-none">
              {block.title}
            </h2>
            <p className="num text-3xl font-semibold tracking-tight" aria-label={`${block.title} total`}>
              {formatMoney(blockTotal, 'RUB', { digits: 0 })}
            </p>
            {previousTotal !== undefined && <BlockChange now={blockTotal} before={previousTotal} title={block.title} />}
          </div>
          <div className="flex flex-col items-end gap-3">
            <SaveIndicator editor={editor} />
            <div className="flex flex-wrap justify-end gap-2">
              <RestoreArchived archived={archived} onRestore={(p) => void restorePosition(p)} />
              {block.priced && (
                <Button variant="outline" size="sm" aria-disabled={refreshing || undefined} className="aria-disabled:opacity-50" onClick={() => void refreshPrices()}>
                  <RefreshCw className={cn('size-4', refreshing && 'animate-spin motion-reduce:animate-none')} aria-hidden />
                  {refreshing ? 'Refreshing prices…' : 'Refresh prices'}
                </Button>
              )}
              <Button ref={addButton} variant="outline" size="sm" onClick={() => setAdding(true)} disabled={!positions}>
                <Plus className="size-4" aria-hidden />
                Add position
              </Button>
            </div>
          </div>
        </div>
        {legacyPrevious && (
          <p className="text-sm text-muted-foreground">Last week came from the spreadsheet import and has no per-position values to compare with.</p>
        )}
        {/* Always mounted, so a screen reader announces each new text. Empty: out of the layout. */}
        <p role="status" className="text-sm empty:sr-only">
          {summary === NOT_REFRESHED && fixSteps.some((st) => st.id !== block.id) ? (
            <>
              Prices were not refreshed: fix <StepLinks steps={fixSteps} onGo={onGoStep} /> first.
            </>
          ) : (
            summary
          )}
        </p>
        {moved && (
          <p role="status" className="text-sm">
            {moved.verb} {moved.name} to{' '}
            <button type="button" className="font-medium underline underline-offset-2" onClick={() => onGoStep(moved.target.id)}>
              {moved.target.title}
            </button>
            .
          </p>
        )}
        {unpriced.length > 0 && summary !== '' && summary !== NOT_REFRESHED && <UnpricedReport groups={groupUnpriced(unpriced, nameOf)} />}
        {rowErrorList.length > 0 && (
          <ul role="alert" className="rounded-(--radius) border border-negative p-3 text-sm text-negative">
            {rowErrorList.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        )}
        {block.id === 'debts' && <p className="text-sm text-muted-foreground">Type liabilities the way the bank shows them; they are saved as negative.</p>}
        {editor.removed && (
          <p role="status" className="flex flex-wrap items-center gap-3 rounded-(--radius) bg-muted p-3 text-sm">
            <span>
              {editor.removed.archived ? 'Archived' : 'Removed'} {editor.removed.name} ({blockOfClass(editor.removed.item.asset_class)?.label ?? 'balances'}
              ){editor.removed.archived ? ' and removed it from this week.' : ' from this week.'}
            </span>
            <Button size="sm" variant="outline" onClick={() => void editor.undoRemove()}>
              Undo
            </Button>
            <Button size="sm" variant="ghost" onClick={editor.dismissRemoved}>
              Dismiss
            </Button>
          </p>
        )}
        {blockItems.length === 0 && <p className="py-6 text-center text-muted-foreground">No positions here this week. Add one to get started.</p>}
        <BalancesGrid
          key={block.id}
          items={blockItems}
          previous={previousItems}
          meta={meta}
          snapshotDate={draft.date}
          isPriced={isPriced}
          issues={issuesByPosition}
          texts={editor.texts}
          dirty={editor.dirty}
          errors={editor.errors}
          notes={editor.notes}
          rowErrors={editor.rowErrors}
          classTotals={classTotals}
          hideSectionBar={block.classes.length === 1}
          sortId={block.id}
          onText={editor.onText}
          onPasteReject={editor.setCellError}
          onCommit={editor.onCommit}
          onReturnCommit={editor.commitReturn}
          onReturnRevert={editor.revertReturn}
          onRemove={(id) => void editor.removeItem(id)}
        />
      </Card>

      {missing.length > 0 && (
        <Card className="flex flex-col gap-3">
          <h3 className="text-lg">Active positions missing from this week</h3>
          <p className="text-sm text-muted-foreground">Add them to enter a balance, or archive them if they are gone.</p>
          <ul className="flex flex-col divide-y divide-border">
            {missing.map((i) => {
              const p = positionById.get(i.position_id!)
              const last = previousItems.get(i.position_id!)
              return (
                <li key={i.position_id} className="flex items-center justify-between gap-3 py-2">
                  <span>
                    <span className="font-medium">{p?.name ?? `Position ${i.position_id}`}</span>
                    {p && <span className="ml-2 text-sm text-muted-foreground">{p.ccy}</span>}
                  </span>
                  {p && (
                    <label className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
                      <input
                        type="checkbox"
                        aria-label={`Counts towards the investment portfolio: ${p.name}`}
                        checked={investPending.get(p.id) ?? p.in_invest_portfolio}
                        aria-disabled={investPending.has(p.id) || undefined}
                        onChange={(e) => !investPending.has(p.id) && void setInvest(p, e.target.checked)}
                        className="size-4 accent-primary"
                      />
                      Invest
                    </label>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!p}
                    onClick={() => p && void editor.addPosition(p.id, PRICED_CLASSES.includes(p.asset_class), last)}
                  >
                    <Plus className="size-4" aria-hidden />
                    Add to this week
                  </Button>
                  <Button size="sm" variant="ghost" disabled={!p} aria-label={p ? `Archive ${p.name}` : 'Archive'} onClick={() => p && void archivePosition(p)}>
                    Archive
                  </Button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      <div className="flex justify-between gap-3">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onNext}>{nextLabel}</Button>
      </div>
      {edits.confirmation}
      <PositionDialog
        open={editing !== null}
        editing={editing ?? undefined}
        onClose={() => setEditing(null)}
        onArchive={(p) => {
          // Only a removed row leaves the pencil without a target; a reopened week keeps its row (and the focus).
          if (!draft.reopened) refocusAdd.current = true
          return archivePosition(p)
        }}
        // Through the editor's queue: whatever is typed is saved first, then the PATCHes, then the draft reloads.
        onSave={async (run) => {
          const edited = editing
          setMoved(null)
          const error = await editor.renameInline(run)
          if (error) throw new Error(error)
          if (edited) announceMove(edited.id, edited.name, 'Moved')
        }}
      />
      <PositionDialog
        open={adding}
        editing={undefined}
        defaultClass={block.classes[0]}
        onClose={() => setAdding(false)}
        // Through the editor's queue, after anything typed or sent before it. Starts at zero: type over it.
        onCreated={(p) => {
          setMoved(null)
          void editor.addPosition(p.id, PRICED_CLASSES.includes(p.asset_class)).then((ok) => ok && announceMove(p.id, p.name, 'Added'))
        }}
      />
    </div>
  )
}
