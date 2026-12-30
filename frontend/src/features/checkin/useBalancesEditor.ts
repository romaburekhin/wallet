import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, deleteItem, getSnapshot, qk, refreshPrices as refreshPricesCall, updatePosition, updateSnapshot, upsertItems } from '@/api/hooks'
import type { components } from '@/api/schema'
import { PRICED_CLASSES } from '@/lib/labels'
import { compareDecimal, formatMoney } from '@/lib/money'
import { parseAmountInput } from '@/lib/expression'
import { parseField, type FieldKind } from '@/lib/numberInput'
import { RETURN_PCT_ERROR, parseReturnPct } from '@/lib/returnPct'
import { cellKey, type CellField } from './cells'

type Item = components['schemas']['SnapshotItemRead']
type Input = components['schemas']['SnapshotItemInput']
type Detail = components['schemas']['SnapshotDetail']
type AssetClass = components['schemas']['AssetClass']
type PriceRefreshResult = components['schemas']['PriceRefreshResult']

export type SavePhase = 'idle' | 'saving' | 'saved' | 'error'
export interface SaveStatus {
  phase: SavePhase
  message?: string
  /** True when trying again can help (network, server error); false when the user must fix something. */
  retryable?: boolean
}

export interface RemovedRow {
  name: string
  item: Item
  /** The position was archived too: undo reactivates it before the row comes back. */
  archived?: boolean
}

const DEBOUNCE_MS = 350
const KIND: Record<CellField, FieldKind> = { qty: 'qty', price: 'price', value: 'balance' }

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : 'Unknown error'
}
const isUnprocessable = (e: unknown) => e instanceof ApiError && e.status === 422

function serverValue(item: Item, field: CellField): string {
  return field === 'qty' ? (item.qty ?? '0') : field === 'price' ? (item.price ?? '0') : item.value_ccy
}

interface Committed {
  /** Normalised value that will be (or is being) sent. */
  value: string
  /** The text the user typed to get it, so the cell can be cleared once the server confirms. */
  text: string
}

interface Row {
  pid: number
  name: string
  input: Input
  sent: { key: string; value: string; text: string }[]
}

const without = <T,>(rec: Record<string, T>, drop: (key: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(rec).filter(([k]) => !drop(k)))

/**
 * Holds what the user typed in the balances table and saves it.
 *
 * - Typed text is display state. What gets sent is only ever a committed, validated, normalised value
 *   (commit = blur, Enter, Tab). An invalid cell is never queued; it shows an error and keeps its text.
 * - Every mutation of the draft (save, remove, add, currency or bank change, discard) goes through one promise queue, so two requests for
 *   the same draft never overlap and their responses are applied in order.
 * - A committed value is compared with the last queued or sent value for that cell, not with the cache.
 * - Liability balances typed as positive are negated (the bank shows them positive); the cell says so.
 * - On a 422 for a batch the rows are retried one by one, so one bad row cannot block the others.
 * - Leaving the page flushes whatever is queued, after any request still in flight.
 */
export function useBalancesEditor(snapshotId: number, items: Item[], classOf: (item: Item) => AssetClass) {
  const qc = useQueryClient()
  const [texts, setTextsState] = useState<Record<string, string>>({})
  const [errors, setErrorsState] = useState<Record<string, string>>({})
  const [notes, setNotesState] = useState<Record<string, string>>({})
  const [rowErrors, setRowErrorsState] = useState<Record<number, string>>({})
  const [dirty, setDirtyState] = useState<ReadonlySet<string>>(new Set())
  const [status, setStatus] = useState<SaveStatus>({ phase: 'idle' })
  const [removed, setRemoved] = useState<RemovedRow | null>(null)

  const textsRef = useRef(texts)
  const errorsRef = useRef(errors)
  const notesRef = useRef(notes)
  const rowErrorsRef = useRef(rowErrors)
  const dirtyRef = useRef<Set<string>>(new Set())
  const itemsRef = useRef(items)
  const classOfRef = useRef(classOf)
  const committed = useRef(new Map<string, Committed>())
  /** Return % values on their way to the server, by cell key. */
  const returns = useRef(new Map<string, { value: number; text: string }>())
  /**
   * Cells whose last save failed, or was saved without the week reloading: the row cannot be trusted, so whatever is
   * committed next is sent. `saved` is the value the server took but the row may not show yet.
   */
  const unsure = useRef(new Map<string, { saved?: number }>())
  const pending = useRef(new Set<number>())
  const inFlight = useRef(0)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pasteErrors = useRef(new Set<string>()) // cell errors from a rejected paste (they clear on blur)
  const flushRef = useRef<() => Promise<void>>(async () => {})
  /** The error of the last failed save, kept while rows are still unsaved so a later success cannot hide it. */
  const saveError = useRef<SaveStatus | null>(null)

  useEffect(() => {
    itemsRef.current = items
    classOfRef.current = classOf
  })

  const failSave = (status: SaveStatus) => {
    saveError.current = status
    setStatus(status)
  }
  /** After a queued change succeeded: "saved", unless typed rows are still unsent or rejected (the error stays, with Try again). */
  const finishOk = () => {
    if (saveError.current && (pending.current.size > 0 || Object.keys(rowErrorsRef.current).length > 0)) setStatus(saveError.current)
    else {
      saveError.current = null
      setStatus({ phase: 'saved' })
    }
  }

  const setTexts = (v: Record<string, string>) => {
    textsRef.current = v
    setTextsState(v)
  }
  const setErrors = (v: Record<string, string>) => {
    errorsRef.current = v
    setErrorsState(v)
  }
  const setNotes = (v: Record<string, string>) => {
    notesRef.current = v
    setNotesState(v)
  }
  const setRowErrors = (v: Record<number, string>) => {
    rowErrorsRef.current = v
    setRowErrorsState(v)
  }
  const setDirty = (v: Set<string>) => {
    dirtyRef.current = v
    setDirtyState(v)
  }

  const clearTimer = () => {
    clearTimeout(timer.current)
    timer.current = undefined
  }

  /** Runs `fn` after everything queued before it, whether that succeeded or failed. */
  const enqueue = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(() => fn())
    queue.current = run.catch(() => undefined)
    return run
  }, [])

  const applyDetail = useCallback(
    async (detail: Detail) => {
      // A refetch started before this response would overwrite it with older data.
      await qc.cancelQueries({ queryKey: qk.snapshot(snapshotId) })
      qc.setQueryData(qk.snapshot(snapshotId), detail)
      itemsRef.current = detail.items
      void qc.invalidateQueries({ queryKey: qk.snapshots, exact: true })
    },
    [qc, snapshotId],
  )

  const isUnsaved = useCallback(
    () => dirtyRef.current.size > 0 || inFlight.current > 0 || pending.current.size > 0 || Object.keys(rowErrorsRef.current).length > 0,
    [],
  )

  const buildRow = (pid: number): Row | undefined => {
    const item = itemsRef.current.find((i) => i.position_id === pid)
    if (!item) return undefined
    const priced = PRICED_CLASSES.includes(classOfRef.current(item))
    const fields: CellField[] = priced ? ['qty', 'price'] : ['value']
    const sent: Row['sent'] = []
    const v: Partial<Record<CellField, string>> = {}
    for (const f of fields) {
      const key = cellKey(pid, f)
      const c = committed.current.get(key)
      if (c) sent.push({ key, value: c.value, text: c.text })
      v[f] = c?.value ?? serverValue(item, f)
    }
    if (!sent.length) return undefined
    const input: Input = priced ? { position_id: pid, qty: v.qty, price: v.price } : { position_id: pid, value_ccy: v.value }
    return { pid, name: item.position_name ?? `Position ${pid}`, input, sent }
  }

  /** Forgets typed text only when the server confirmed exactly that value; anything typed meanwhile stays. */
  const settle = (row: Row) => {
    const nextTexts = { ...textsRef.current }
    const nextDirty = new Set(dirtyRef.current)
    for (const s of row.sent) {
      const cur = committed.current.get(s.key)
      if (cur && cur.value === s.value) {
        committed.current.delete(s.key)
        if (nextTexts[s.key] === cur.text) delete nextTexts[s.key]
        if (!errorsRef.current[s.key]) nextDirty.delete(s.key)
      } else if (!cur && nextTexts[s.key] === s.text) {
        // The committed entry is gone (a discard dropped it) but the server did confirm this text.
        delete nextTexts[s.key]
        if (!errorsRef.current[s.key]) nextDirty.delete(s.key)
      }
    }
    setTexts(nextTexts)
    setDirty(nextDirty)
  }

  const markRowError = (row: Row, e: unknown) => {
    pending.current.delete(row.pid)
    setRowErrors({ ...rowErrorsRef.current, [row.pid]: `${row.name}: ${errorText(e)}` })
  }

  const flush = useCallback(async () => {
    const ids = [...pending.current]
    pending.current.clear()
    const rows = ids.map(buildRow).filter((r): r is Row => r !== undefined)
    if (!rows.length) return
    inFlight.current += 1
    setStatus({ phase: 'saving' })
    try {
      try {
        await applyDetail(await upsertItems(snapshotId, rows.map((r) => r.input)))
        rows.forEach(settle)
        { saveError.current = null; setStatus({ phase: 'saved' }) }
      } catch (e) {
        if (!isUnprocessable(e)) {
          for (const r of rows) pending.current.add(r.pid)
          failSave({ phase: 'error', message: errorText(e), retryable: true })
        } else if (rows.length === 1) {
          markRowError(rows[0], e)
          failSave({ phase: 'error', message: 'A row was rejected. Fix it in the table.', retryable: false })
        } else {
          // The batch is all-or-nothing on the server: retry row by row to find the bad one(s).
          let transient: unknown
          let rejected = 0
          for (const r of rows) {
            try {
              await applyDetail(await upsertItems(snapshotId, [r.input]))
              settle(r)
            } catch (err) {
              if (isUnprocessable(err)) {
                markRowError(r, err)
                rejected += 1
              } else {
                pending.current.add(r.pid)
                transient = err
              }
            }
          }
          if (transient) failSave({ phase: 'error', message: errorText(transient), retryable: true })
          else if (rejected) failSave({ phase: 'error', message: `${rejected} row${rejected > 1 ? 's were' : ' was'} rejected. Fix them in the table.`, retryable: false })
          else { saveError.current = null; setStatus({ phase: 'saved' }) }
        }
      }
    } finally {
      inFlight.current -= 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyDetail, snapshotId])

  useEffect(() => {
    flushRef.current = flush
  }, [flush])

  const schedule = useCallback(() => {
    clearTimer()
    timer.current = setTimeout(() => {
      timer.current = undefined
      void enqueue(() => flushRef.current())
    }, DEBOUNCE_MS)
  }, [enqueue])

  const onText = useCallback((key: string, text: string) => {
    setTexts({ ...textsRef.current, [key]: text })
    if (errorsRef.current[key]) setErrors(without(errorsRef.current, (k) => k === key))
    if (notesRef.current[key]) setNotes(without(notesRef.current, (k) => k === key))
  }, [])

  const onCommit = useCallback(
    (positionId: number, field: CellField) => {
      const key = cellKey(positionId, field)
      const text = textsRef.current[key]
      if (text === undefined) {
        // Nothing typed (e.g. a rejected paste): the field shows its last valid value, so the error no longer applies.
        if (errorsRef.current[key] && pasteErrors.current.has(key)) {
          pasteErrors.current.delete(key)
          setErrors(without(errorsRef.current, (k) => k === key))
        }
        return
      }
      const item = itemsRef.current.find((i) => i.position_id === positionId)
      if (!item) return
      const parsed = parseField(KIND[field], text, (raw) => parseAmountInput(raw, field === 'value' ? 4 : 8))
      if (!parsed.ok) {
        // Never queued: the cell keeps its text and shows why.
        pasteErrors.current.delete(key)
        setErrors({ ...errorsRef.current, [key]: parsed.error })
        setDirty(new Set(dirtyRef.current).add(key))
        return
      }
      let value = parsed.value
      if (field === 'value' && classOfRef.current(item) === 'liability' && compareDecimal(value, '0') > 0) {
        value = `-${value}`
        setNotes({ ...notesRef.current, [key]: `Liabilities are stored as negative: saved as ${formatMoney(value, item.ccy)}` })
      }

      const queued = committed.current.get(key)
      const baseline = queued?.value ?? serverValue(item, field)
      if (compareDecimal(value, baseline) === 0) {
        if (queued) {
          committed.current.set(key, { value, text }) // same value again: let the pending save clear this text
        } else {
          setTexts(without(textsRef.current, (k) => k === key))
          const next = new Set(dirtyRef.current)
          next.delete(key)
          setDirty(next)
        }
        return
      }
      // A changed value is a new attempt: the old rejection no longer applies. (The same value keeps it, see above.)
      if (rowErrorsRef.current[positionId]) {
        const { [positionId]: _gone, ...rest } = rowErrorsRef.current
        void _gone
        setRowErrors(rest)
      }
      committed.current.set(key, { value, text })
      setDirty(new Set(dirtyRef.current).add(key))
      pending.current.add(positionId)
      schedule()
    },
    [schedule],
  )

  const saveNow = useCallback(async () => {
    for (const key of committed.current.keys()) pending.current.add(Number(key.split(':')[0]))
    clearTimer()
    await enqueue(() => flushRef.current())
  }, [enqueue])

  const clearRow = (positionId: number) => {
    pending.current.delete(positionId)
    returns.current.delete(cellKey(positionId, 'return'))
    unsure.current.delete(cellKey(positionId, 'return'))
    const prefix = `${positionId}:`
    for (const k of [...committed.current.keys()]) if (k.startsWith(prefix)) committed.current.delete(k)
    const drop = (k: string) => k.startsWith(prefix)
    setTexts(without(textsRef.current, drop))
    setErrors(without(errorsRef.current, drop))
    setNotes(without(notesRef.current, drop))
    setDirty(new Set([...dirtyRef.current].filter((k) => !drop(k))))
    const { [positionId]: _gone, ...rest } = rowErrorsRef.current
    void _gone
    setRowErrors(rest)
  }

  /** Sends every committed-but-unsent value now. Call it inside the queue, before a change that must come after them. */
  const flushTyped = useCallback(async () => {
    for (const key of committed.current.keys()) pending.current.add(Number(key.split(':')[0]))
    clearTimer()
    await flushRef.current()
  }, [])

  const mutate = useCallback(
    (fn: () => Promise<Detail>, after?: () => void) =>
      enqueue(async () => {
        inFlight.current += 1
        setStatus({ phase: 'saving' })
        try {
          await applyDetail(await fn())
          after?.()
          finishOk()
          return true
        } catch (e) {
          // Typed rows that are still unsaved keep their error and "Try again"; this change's error is named with it.
          const held = pending.current.size > 0 || Object.keys(rowErrorsRef.current).length > 0 ? saveError.current : null
          if (held?.phase === 'error') setStatus({ ...held, message: `${held.message}. ${errorText(e)}` })
          else setStatus({ phase: 'error', message: errorText(e), retryable: false })
          return false
        } finally {
          inFlight.current -= 1
        }
      }),
    [applyDetail, enqueue],
  )

  /**
   * Runs a change to a position or instrument (currency, bank) in the queue: first saves whatever is typed, then runs it, then
   * reloads positions and the draft: the server revalues the draft's rows, which keep their numbers.
   * Resolves to false (and shows the error in the save status) when the change was rejected. `reloadFailed` words the error
   * for a change that was saved but whose reload failed.
   */
  const runChange = useCallback(
    (fn: () => Promise<unknown>, reloadFailed?: string) =>
      mutate(async () => {
        // What was typed goes first, so the change sees (and revalues) the saved numbers and nothing typed is lost.
        await flushTyped()
        await fn()
        try {
          await Promise.all([qc.invalidateQueries({ queryKey: ['positions'] }), qc.invalidateQueries({ queryKey: ['instruments'] })])
          return await getSnapshot(snapshotId)
        } catch (e) {
          // The change itself went through: say so, instead of a bare network error.
          if (reloadFailed) throw new Error(`${reloadFailed}: ${errorText(e)}`)
          throw e
        }
      }),
    [mutate, qc, snapshotId, flushTyped],
  )

  /** Forgets what was typed into a Return % cell, so it shows the saved value. */
  const dropReturnText = useCallback((key: string) => {
    setTexts(without(textsRef.current, (k) => k === key))
    setErrors(without(errorsRef.current, (k) => k === key))
    const next = new Set(dirtyRef.current)
    next.delete(key)
    setDirty(next)
  }, [])

  /**
   * Commits a Return % cell (blur or Enter). It is a PATCH of the position, not a row of the draft, so it goes through
   * `runChange`: typed balances first, then the PATCH, then the draft reloads. The cell stays dirty until then, which holds
   * back finalizing and leaving the page like an unsaved balance, and it stays so after a failure: committing it again
   * retries, Escape gives up. Compared with the queued value, else with the ROW's: a reopened week's row may differ from
   * the position, and sending the position's value again is what updates the row.
   */
  const commitReturn = useCallback(
    (positionId: number) => {
      const key = cellKey(positionId, 'return')
      const text = textsRef.current[key]
      if (text === undefined) return
      const item = itemsRef.current.find((i) => i.position_id === positionId)
      if (!item) return
      const value = parseReturnPct(text)
      if (value === null) {
        setErrors({ ...errorsRef.current, [key]: RETURN_PCT_ERROR })
        setDirty(new Set(dirtyRef.current).add(key))
        return
      }
      const queued = returns.current.get(key)
      if (queued && queued.value === value) {
        queued.text = text // same value again: let the pending save clear this text
        return
      }
      if (!queued && !unsure.current.has(key) && value === item.return_pct) return dropReturnText(key)
      const request = { value, text }
      returns.current.set(key, request)
      setErrors(without(errorsRef.current, (k) => k === key))
      setDirty(new Set(dirtyRef.current).add(key))
      const name = item.position_name ?? `Position ${positionId}`
      const reloadFailed = `The return % of ${name} was saved, but the week could not be reloaded`
      let failure = reloadFailed
      let patched = false
      void runChange(async () => {
        try {
          await updatePosition(positionId, { return_pct: value })
          patched = true
        } catch (e) {
          failure = `Could not change the return % of ${name}: ${errorText(e)}`
          throw new Error(failure)
        }
      }, reloadFailed).then((ok) => {
        if (ok) unsure.current.delete(key)
        else {
          unsure.current.set(key, { saved: patched ? value : unsure.current.get(key)?.saved })
          if (patched) void qc.invalidateQueries({ queryKey: qk.snapshot(snapshotId) })
        }
        // A newer request is queued behind this one (or the row is gone): that one settles the cell.
        if (returns.current.get(key) !== request) return
        returns.current.delete(key)
        if (textsRef.current[key] !== request.text) return // typed again meanwhile: the next commit decides
        if (ok) dropReturnText(key)
        else setErrors({ ...errorsRef.current, [key]: failure })
      })
    },
    [runChange, dropReturnText, qc, snapshotId],
  )

  /** Escape in a Return % cell: back to the value being saved, else the saved one. */
  const revertReturn = useCallback(
    (positionId: number) => {
      const key = cellKey(positionId, 'return')
      const queued = returns.current.get(key)
      if (queued) {
        setTexts({ ...textsRef.current, [key]: queued.text })
        setErrors(without(errorsRef.current, (k) => k === key))
        return
      }
      const saved = unsure.current.get(key)?.saved
      const row = itemsRef.current.find((i) => i.position_id === positionId)
      // Saved, but the row still shows the old number: keep showing what was saved, flagged until the week reloads.
      if (saved !== undefined && row && row.return_pct !== saved) {
        setTexts({ ...textsRef.current, [key]: String(saved) })
        setErrors({ ...errorsRef.current, [key]: `Return % ${saved} was saved, but the week could not be reloaded. Press Enter to try again.` })
        setDirty(new Set(dirtyRef.current).add(key))
        return
      }
      dropReturnText(key)
      // The failure was given up on: with nothing else unsaved, its message goes too.
      if (unsure.current.has(key) && dirtyRef.current.size === 0 && pending.current.size === 0) {
        setStatus((s) => (s.phase === 'error' && !s.retryable ? { phase: 'idle' } : s))
      }
    },
    [dropReturnText],
  )

  /**
   * Runs a price refresh in the queue: what is typed is saved first (so a typed price is "manual" and the refresh leaves it
   * alone), then the refresh runs and its draft replaces the table's data. Resolves to the per-row result; to 'unsaved'
   * when a typed value could not be saved (or is invalid), in which case nothing is refreshed; to null after an error
   * that has been put in the save status.
   */
  const refreshPrices = useCallback(
    (positionIds?: number[]) =>
      enqueue(async (): Promise<PriceRefreshResult | 'unsaved' | null> => {
        inFlight.current += 1
        setStatus({ phase: 'saving' })
        try {
          await flushTyped()
          // A typed price that is not saved is not "manual" on the server: refreshing now would overwrite it.
          if (pending.current.size > 0 || Object.keys(rowErrorsRef.current).length > 0 || Object.keys(errorsRef.current).length > 0) {
            setStatus(saveError.current ?? { phase: 'idle' })
            return 'unsaved'
          }
          const result = await refreshPricesCall(snapshotId, positionIds)
          await applyDetail(result.snapshot)
          // A refresh also brings bond dates from MOEX.
          void qc.invalidateQueries({ queryKey: ['instruments'] })
          finishOk()
          return result
        } catch (e) {
          setStatus({ phase: 'error', message: `Could not refresh prices: ${errorText(e)}`, retryable: false })
          return null
        } finally {
          inFlight.current -= 1
        }
      }),
    [applyDetail, enqueue, flushTyped, qc, snapshotId],
  )

  /**
   * Changes the draft's date in the queue: what is typed is saved first (so the server revalues the saved numbers at the
   * new date's rates), then the date is patched and the draft and the rates are reloaded. A rejection (409, 422) is returned
   * for the caller to show inline; it does not put the editor into an error state.
   */
  const inline = useCallback(
    (fn: () => Promise<Detail>, precheck?: () => string | null) =>
      enqueue(async (): Promise<string | null> => {
        // Checked inside the queue, right before the request, when everything queued earlier has settled.
        const refused = precheck?.()
        if (refused) return refused
        inFlight.current += 1
        setStatus({ phase: 'saving' })
        try {
          await flushTyped() // what is typed is saved first, so the server sees the saved numbers
          await applyDetail(await fn())
          finishOk()
          return null
        } catch (e) {
          if (saveError.current && (pending.current.size > 0 || Object.keys(rowErrorsRef.current).length > 0)) setStatus(saveError.current)
          else setStatus((s) => (s.phase === 'saving' ? { phase: 'idle' } : s))
          return errorText(e)
        } finally {
          inFlight.current -= 1
        }
      }),
    [applyDetail, enqueue, flushTyped],
  )

  const changeDate = useCallback(
    (date: string, precheck?: () => string | null) =>
      inline(async () => {
        const detail = await updateSnapshot(snapshotId, { date })
        await Promise.all([qc.invalidateQueries({ queryKey: ['fx-rates'] }), qc.invalidateQueries({ queryKey: ['fx-series'] })])
        return detail
      }, precheck),
    [inline, qc, snapshotId],
  )

  /** Renames a position or instrument, or edits a ticker, inline: `fn` is the PATCH; positions, instruments and the draft reload after it. */
  const renameInline = useCallback(
    (fn: () => Promise<unknown>) =>
      inline(async () => {
        await fn()
        await Promise.all([qc.invalidateQueries({ queryKey: ['positions'] }), qc.invalidateQueries({ queryKey: ['instruments'] })])
        return getSnapshot(snapshotId)
      }),
    [inline, qc, snapshotId],
  )

  /** Removes a sold position from the draft; `removed` offers an undo. */
  const removeItem = useCallback(
    (positionId: number) => {
      const item = itemsRef.current.find((i) => i.position_id === positionId)
      clearRow(positionId)
      return mutate(
        () => deleteItem(snapshotId, positionId),
        () => item && setRemoved({ name: item.position_name ?? `Position ${positionId}`, item }),
      )
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mutate, snapshotId],
  )

  /** Adds a position to the draft starting from `seed` (last week's values when known), else zero. */
  const addPosition = useCallback(
    (positionId: number, priced: boolean, seed?: { qty?: string | null; price?: string | null; value_ccy?: string | null }) =>
      mutate(async () => {
        // An Undo banner for this position is stale once it gets a row again.
        setRemoved((r) => (r?.item.position_id === positionId ? null : r))
        await flushTyped() // typed numbers are saved before the new row goes in
        return upsertItems(snapshotId, [
          priced
            ? { position_id: positionId, qty: seed?.qty ?? '0', price: seed?.price ?? '0' }
            : { position_id: positionId, value_ccy: seed?.value_ccy ?? '0' },
        ])
      }),
    [mutate, snapshotId, flushTyped],
  )

  /**
   * Archives a position in the queue. `patch` is the PATCH that archives it. With `removeRow` the draft's row goes too (a
   * new week's draft): the row's editor state is cleared like removeItem does, so a typed or invalid cell of it cannot block
   * finalizing, and `removed` offers an undo. Without it (a reopened week) the row stays: history is not rewritten.
   * If the PATCH went through but the row could not be removed, positions and the draft reload anyway and the error says so.
   */
  const archiveRow = useCallback(
    (positionId: number, name: string, patch: () => Promise<unknown>, removeRow: boolean) => {
      const item = itemsRef.current.find((i) => i.position_id === positionId)
      if (removeRow) clearRow(positionId)
      return enqueue(async () => {
        inFlight.current += 1
        setStatus({ phase: 'saving' })
        let patched = false
        try {
          await flushTyped()
          try {
            await patch()
          } catch (e) {
            throw new Error(`Could not archive ${name}: ${errorText(e)}`)
          }
          patched = true
          if (removeRow && item) {
            try {
              await deleteItem(snapshotId, positionId)
            } catch (e) {
              // A row that is already gone is fine.
              if (!(e instanceof ApiError && e.status === 404)) throw new Error(`${name} is archived, but its row could not be removed from this week: ${errorText(e)}`)
            }
          }
          await qc.invalidateQueries({ queryKey: ['positions'] })
          await applyDetail(await getSnapshot(snapshotId))
          if (removeRow && item) setRemoved({ name, item, archived: true })
          finishOk()
          return true
        } catch (e) {
          if (patched) {
            // The position is archived whatever happened to the row: show the real state.
            try {
              await qc.invalidateQueries({ queryKey: ['positions'] })
              await applyDetail(await getSnapshot(snapshotId))
            } catch {
              /* the error below still tells what happened */
            }
          }
          setStatus({ phase: 'error', message: errorText(e), retryable: false })
          return false
        } finally {
          inFlight.current -= 1
        }
      })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applyDetail, enqueue, flushTyped, qc, snapshotId],
  )

  const undoRemove = useCallback(() => {
    if (!removed || removed.item.position_id === null) return Promise.resolve()
    const { item, archived } = removed
    setRemoved(null)
    const priced = PRICED_CLASSES.includes(classOfRef.current(item))
    if (!archived) return addPosition(item.position_id!, priced, item)
    // Reactivate first, then bring the row back with its previous values.
    return mutate(async () => {
      await flushTyped()
      await updatePosition(item.position_id!, { is_active: true })
      await qc.invalidateQueries({ queryKey: ['positions'] })
      return upsertItems(snapshotId, [
        priced
          ? { position_id: item.position_id!, qty: item.qty ?? '0', price: item.price ?? '0' }
          : { position_id: item.position_id!, value_ccy: item.value_ccy ?? '0' },
      ])
    })
  }, [addPosition, flushTyped, mutate, qc, removed, snapshotId])

  /**
   * Drops everything queued up front, waits for the request in flight, then runs `fn` (the discard call).
   * Typed state is cleared only after `fn` succeeded; if it fails the edits are restored and saved again.
   */
  const discard = useCallback(
    <T,>(fn: () => Promise<T>): Promise<T> => {
      clearTimer()
      const droppedPending = new Set(pending.current)
      const droppedCommitted = new Map(committed.current)
      pending.current.clear()
      committed.current.clear()
      return enqueue(async () => {
        try {
          const result = await fn()
          // Everything is gone with the draft: no queued row, no failed-save status to trip the leave dialog.
          pending.current.clear()
          returns.current.clear()
          unsure.current.clear()
          setStatus({ phase: 'idle' })
          setTexts({})
          setErrors({})
          setNotes({})
          setRowErrors({})
          setDirty(new Set())
          return result
        } catch (e) {
          // Put the edits back and queue them again, except values the server has meanwhile confirmed.
          const nextDirty = new Set(dirtyRef.current)
          for (const [k, v] of droppedCommitted) {
            if (committed.current.has(k)) continue
            const pid = Number(k.split(':')[0])
            const item = itemsRef.current.find((i) => i.position_id === pid)
            const field = k.split(':')[1] as CellField
            if (!item || compareDecimal(v.value, serverValue(item, field)) === 0) continue
            committed.current.set(k, v)
            nextDirty.add(k)
            if (!rowErrorsRef.current[pid]) pending.current.add(pid)
          }
          for (const pid of droppedPending) if (!rowErrorsRef.current[pid]) pending.current.add(pid)
          setDirty(nextDirty)
          if (pending.current.size) schedule()
          throw e
        }
      })
    },
    [enqueue, schedule],
  )

  /** Shows an error on a cell without queueing anything (a rejected paste). */
  const setCellError = useCallback((key: string, message: string) => {
    pasteErrors.current.add(key)
    setErrors({ ...errorsRef.current, [key]: message })
  }, [])

  useEffect(
    () => () => {
      // Leaving the page: send what is queued, after any request still in flight.
      clearTimer()
      if (pending.current.size) void enqueue(() => flushRef.current())
    },
    [enqueue],
  )

  const hasUnsaved = dirty.size > 0 || Object.keys(rowErrors).length > 0 || status.phase === 'saving'
  /** Something the user has to fix: an invalid cell, a rejected row or a failed save (not just a save in progress). */
  const hasProblems = Object.keys(errors).length > 0 || Object.keys(rowErrors).length > 0 || status.phase === 'error'
  return {
    texts,
    errors,
    notes,
    rowErrors,
    dirty,
    status,
    removed,
    hasUnsaved,
    hasProblems,
    setCellError,
    isUnsaved,
    onText,
    onCommit,
    commitReturn,
    revertReturn,
    saveNow,
    removeItem,
    archiveRow,
    undoRemove,
    dismissRemoved: () => setRemoved(null),
    addPosition,
    runChange,
    refreshPrices,
    changeDate,
    renameInline,
    discard,
  }
}
