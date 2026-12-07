import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError, useSnapshot } from '@/api/hooks'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import type { components } from '@/api/schema'
import { cellKey } from './cells'
import { useBalancesEditor } from './useBalancesEditor'

type Input = components['schemas']['SnapshotItemInput']

const DEBIT_CARD = 1
const SAVINGS = 2
const MORTGAGE = 9 // liability
const SHARES = 11 // priced

const realUpsert = mockApi.upsertItems

let draftId = 0

beforeEach(async () => {
  vi.useFakeTimers()
  setMockDelay(0)
  resetMockState()
  mockApi.upsertItems = realUpsert
  draftId = (await mockApi.createSnapshot({ date: '2026-11-21' })).id
})

afterEach(() => {
  cleanup()
  mockApi.upsertItems = realUpsert
  vi.useRealTimers()
})

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const view = renderHook(
    () => {
      const q = useSnapshot(draftId)
      return { editor: useBalancesEditor(draftId, q.data?.items ?? [], (i) => i.asset_class), items: q.data?.items }
    },
    { wrapper },
  )
  return view
}

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function ready() {
  const view = setup()
  await settle(10)
  expect(view.result.current.items).toBeDefined()
  return view
}

type View = Awaited<ReturnType<typeof ready>>

function type(view: View, pid: number, field: 'qty' | 'price' | 'value', text: string) {
  act(() => view.result.current.editor.onText(cellKey(pid, field), text))
}
function commit(view: View, pid: number, field: 'qty' | 'price' | 'value') {
  act(() => view.result.current.editor.onCommit(pid, field))
}

/** Replaces upsertItems with a spy; `gate` lets a test hold a request in flight. */
function spyUpsert(gate?: () => Promise<void>) {
  const calls: Input[][] = []
  mockApi.upsertItems = async (id, inputs) => {
    calls.push(inputs)
    await gate?.()
    return realUpsert(id, inputs)
  }
  return calls
}

async function serverValue(pid: number): Promise<string | undefined> {
  return (await mockApi.snapshot(draftId)).items.find((i) => i.position_id === pid)?.value_ccy
}

describe('formulas', () => {
  it('saves the result of a formula typed into a balance and shows it', async () => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, DEBIT_CARD, 'value', '=500+25')
    commit(view, DEBIT_CARD, 'value')
    await settle(2000)
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toMatchObject({ position_id: DEBIT_CARD, value_ccy: '525' })
    expect(await serverValue(DEBIT_CARD)).toBe('525.0000')
    expect(view.result.current.editor.texts[cellKey(DEBIT_CARD, 'value')]).toBeUndefined() // the cell falls back to the saved number
  })

  it('rounds the result to the field: 8 places for a price and a quantity, 4 for a balance', async () => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, SHARES, 'price', '=1234.5/7')
    type(view, SHARES, 'qty', '=1/3*3')
    type(view, DEBIT_CARD, 'value', '=123.45*1.05*1.05')
    commit(view, SHARES, 'price')
    commit(view, SHARES, 'qty')
    commit(view, DEBIT_CARD, 'value')
    await settle(2000)
    expect(view.result.current.editor.errors).toEqual({})
    const sent = calls.flat()
    expect(sent.find((i) => i.position_id === SHARES)).toMatchObject({ price: '176.35714286' })
    expect(sent.find((i) => i.position_id === DEBIT_CARD)).toMatchObject({ value_ccy: '136.1036' })
  })

  it('never queues a broken formula and keeps its text', async () => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, DEBIT_CARD, 'value', '=5/0')
    commit(view, DEBIT_CARD, 'value')
    await settle(2000)
    expect(calls).toHaveLength(0)
    expect(view.result.current.editor.errors[cellKey(DEBIT_CARD, 'value')]).toMatch(/Can't calculate this/)
    expect(view.result.current.editor.texts[cellKey(DEBIT_CARD, 'value')]).toBe('=5/0')
  })
})

describe('validation before queueing (blocker 1)', () => {
  it.each([
    ['balance', DEBIT_CARD, 'value', '12.34567', /decimal places/],
    ['balance', DEBIT_CARD, 'value', 'abc', /digits/],
    ['balance', DEBIT_CARD, 'value', '1,234', /could mean/],
    ['qty', SHARES, 'qty', '-1', /negative/],
    ['price', SHARES, 'price', '0.123456789', /decimal places/],
    ['qty', SHARES, 'qty', '12345678901234567', /digits/],
  ] as const)('never queues an invalid %s cell (%s)', async (_kind, pid, field, text, message) => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, pid, field, text)
    commit(view, pid, field)
    await settle(2000)
    expect(calls).toHaveLength(0)
    expect(view.result.current.editor.errors[cellKey(pid, field)]).toMatch(message)
    expect(view.result.current.editor.texts[cellKey(pid, field)]).toBe(text) // the text stays
    expect(view.result.current.editor.hasUnsaved).toBe(true)
  })

  it('auto-negates a positive liability and says so', async () => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, MORTGAGE, 'value', '45 000')
    commit(view, MORTGAGE, 'value')
    expect(view.result.current.editor.notes[cellKey(MORTGAGE, 'value')]).toMatch(/saved as/)
    await settle(400)
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toMatchObject({ position_id: MORTGAGE, value_ccy: '-45000' })
    expect(await serverValue(MORTGAGE)).toBe('-45000.0000')
  })

  it('keeps an already negative liability as typed', async () => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, MORTGAGE, 'value', '-45000')
    commit(view, MORTGAGE, 'value')
    await settle(400)
    expect(calls[0][0]).toMatchObject({ value_ccy: '-45000' })
  })

  it('isolates a rejected row so the others still save', async () => {
    const view = await ready()
    const calls: Input[][] = []
    mockApi.upsertItems = async (id, inputs) => {
      calls.push(inputs)
      if (inputs.some((i) => i.position_id === DEBIT_CARD)) throw new ApiError(422, { detail: 'Server says no' })
      return realUpsert(id, inputs)
    }
    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    type(view, SAVINGS, 'value', '222')
    commit(view, SAVINGS, 'value')
    await settle(400)
    await settle(0)
    expect(calls.map((c) => c.length)).toEqual([2, 1, 1]) // the batch, then row by row
    expect(await serverValue(SAVINGS)).toBe('222.0000')
    expect(await serverValue(DEBIT_CARD)).not.toBe('111.0000')
    expect(view.result.current.editor.rowErrors[DEBIT_CARD]).toBe('Debit card: Server says no')
    expect(view.result.current.editor.texts[cellKey(DEBIT_CARD, 'value')]).toBe('111') // not lost
    expect(view.result.current.editor.hasUnsaved).toBe(true)
  })
})

describe('what is sent (should-fix 4 and 5)', () => {
  it('sends only committed values, never text typed after the commit', async () => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, DEBIT_CARD, 'value', '5')
    commit(view, DEBIT_CARD, 'value')
    type(view, DEBIT_CARD, 'value', '999') // still typing, not committed
    await settle(400)
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toMatchObject({ value_ccy: '5' })
    expect(view.result.current.editor.texts[cellKey(DEBIT_CARD, 'value')]).toBe('999') // typed text is kept
  })

  it('compares a commit with the last queued value, not with the cache', async () => {
    const view = await ready()
    const original = view.result.current.items!.find((i) => i.position_id === DEBIT_CARD)!.value_ccy
    let release: () => void = () => undefined
    const calls = spyUpsert(() => new Promise<void>((r) => (release = r)))

    type(view, DEBIT_CARD, 'value', '5')
    commit(view, DEBIT_CARD, 'value')
    await settle(400) // the first save is now in flight
    expect(calls).toHaveLength(1)

    // Back to the value the cache still shows: it differs from what is in flight, so it must be queued.
    type(view, DEBIT_CARD, 'value', original.replace(/\.?0+$/, ''))
    commit(view, DEBIT_CARD, 'value')
    release()
    await settle(0)
    release()
    await settle(400)
    release()
    await settle(0)
    expect(calls).toHaveLength(2)
    expect(await serverValue(DEBIT_CARD)).toBe(original)
  })
})

describe('no lost edits on navigation (blocker 2)', () => {
  it('unmounting while a save is in flight still sends the rows queued behind it', async () => {
    const view = await ready()
    let release: () => void = () => undefined
    const calls = spyUpsert(() => new Promise<void>((r) => (release = r)))

    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    await settle(400) // row A is in flight
    type(view, SAVINGS, 'value', '222')
    commit(view, SAVINGS, 'value') // row B waits for the debounce

    view.unmount() // navigate away
    release()
    await settle(0)
    release()
    await settle(0)
    release()
    await settle(500)
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect(await serverValue(DEBIT_CARD)).toBe('111.0000')
    expect(await serverValue(SAVINGS)).toBe('222.0000')
  })

  it('a timer cleared by unmount does not strand the queued row', async () => {
    const view = await ready()
    spyUpsert()
    type(view, SAVINGS, 'value', '333')
    commit(view, SAVINGS, 'value') // debounce running
    view.unmount()
    await settle(500)
    expect(await serverValue(SAVINGS)).toBe('333.0000')
  })

  it('reports unsaved work through isUnsaved until the server confirmed it', async () => {
    const view = await ready()
    spyUpsert()
    expect(view.result.current.editor.isUnsaved()).toBe(false)
    type(view, SAVINGS, 'value', '444')
    commit(view, SAVINGS, 'value')
    expect(view.result.current.editor.isUnsaved()).toBe(true)
    await settle(400)
    await settle(0)
    expect(view.result.current.editor.isUnsaved()).toBe(false)
    expect(view.result.current.editor.hasUnsaved).toBe(false)
  })
})

describe('serialized mutations (should-fix 6)', () => {
  it('discard drops queued edits and runs after the request in flight', async () => {
    const view = await ready()
    let release: () => void = () => undefined
    const calls = spyUpsert(() => new Promise<void>((r) => (release = r)))
    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    await settle(400) // in flight
    type(view, SAVINGS, 'value', '222')
    commit(view, SAVINGS, 'value') // queued, then discarded

    const order: string[] = []
    const discarded = view.result.current.editor.discard(async () => {
      order.push('discard')
    })
    order.push('requested')
    release()
    await settle(0)
    await act(async () => {
      await discarded
    })
    await settle(1000)
    expect(order).toEqual(['requested', 'discard'])
    expect(calls).toHaveLength(1) // row B was never sent
    expect(view.result.current.editor.isUnsaved()).toBe(false)
  })

  it('removing a row clears its queued edit and offers an undo that restores the old values', async () => {
    const view = await ready()
    const calls = spyUpsert()
    const before = view.result.current.items!.find((i) => i.position_id === SAVINGS)!
    type(view, SAVINGS, 'value', '777')
    commit(view, SAVINGS, 'value')
    await act(async () => {
      await view.result.current.editor.removeItem(SAVINGS)
    })
    await settle(1000)
    expect(calls).toHaveLength(0) // the queued edit was dropped with the row
    expect(view.result.current.items!.some((i) => i.position_id === SAVINGS)).toBe(false)
    expect(view.result.current.editor.removed?.name).toBe('Savings account')

    await act(async () => {
      await view.result.current.editor.undoRemove()
    })
    await settle(10)
    expect(await serverValue(SAVINGS)).toBe(before.value_ccy)
  })
})

describe('rejected rows (N1)', () => {
  function rejectDebitCard() {
    const calls: Input[][] = []
    mockApi.upsertItems = async (id, inputs) => {
      calls.push(inputs)
      if (inputs.some((i) => i.position_id === DEBIT_CARD)) throw new ApiError(422, { detail: 'Server says no' })
      return realUpsert(id, inputs)
    }
    return calls
  }

  it('keeps the rejection when the same value is committed again, and clears it for a new value', async () => {
    const view = await ready()
    const calls = rejectDebitCard()
    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    await settle(400)
    await settle(0)
    expect(view.result.current.editor.rowErrors[DEBIT_CARD]).toBe('Debit card: Server says no')
    const sent = calls.length

    // Tabbing through the cell commits the same value again.
    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    await settle(1000)
    expect(view.result.current.editor.rowErrors[DEBIT_CARD]).toBe('Debit card: Server says no')
    expect(calls).toHaveLength(sent) // not re-sent

    // A different value is a new attempt.
    type(view, DEBIT_CARD, 'value', '112')
    commit(view, DEBIT_CARD, 'value')
    expect(view.result.current.editor.rowErrors[DEBIT_CARD]).toBeUndefined()
    await settle(400)
    expect(calls).toHaveLength(sent + 1)
  })
})

describe('discard (N3)', () => {
  it('keeps typed edits when the discard call fails, and saves them', async () => {
    const view = await ready()
    const calls = spyUpsert()
    type(view, SAVINGS, 'value', '222')
    commit(view, SAVINGS, 'value') // queued, debounce running
    await act(async () => {
      await view.result.current.editor
        .discard(async () => {
          throw new Error('delete failed')
        })
        .catch(() => undefined)
    })
    expect(view.result.current.editor.texts[cellKey(SAVINGS, 'value')]).toBe('222')
    expect(view.result.current.editor.hasUnsaved).toBe(true)
    await settle(500)
    expect(calls).toHaveLength(1)
    expect(await serverValue(SAVINGS)).toBe('222.0000')
  })

  it('clears typed state only after the discard call succeeded', async () => {
    const view = await ready()
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    type(view, SAVINGS, 'value', '222')
    commit(view, SAVINGS, 'value')
    let done = false
    const discarded = view.result.current.editor.discard(async () => {
      await gate
      done = true
    })
    await settle(10)
    expect(done).toBe(false)
    expect(view.result.current.editor.texts[cellKey(SAVINGS, 'value')]).toBe('222') // still there while the call runs
    release()
    await act(async () => {
      await discarded
    })
    expect(view.result.current.editor.texts).toEqual({})
    expect(view.result.current.editor.isUnsaved()).toBe(false)
  })
})

describe('failed discard (N2 catch block) and discard success', () => {
  it('after a failed discard the row the in-flight save confirmed is not restored, and the queued row is sent exactly once', async () => {
    const view = await ready()
    let release: () => void = () => undefined
    const calls = spyUpsert(() => new Promise<void>((r) => (release = r)))
    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    await settle(400) // row A is in flight
    type(view, SAVINGS, 'value', '222')
    commit(view, SAVINGS, 'value') // row B is queued behind it

    const discarded = view.result.current.editor.discard(async () => {
      throw new Error('delete failed')
    })
    release() // A is confirmed by the server while the discard is waiting
    await act(async () => {
      await discarded.catch(() => undefined)
    })
    await settle(500)
    release()
    await settle(500)

    expect(calls.map((c) => c.map((i) => i.position_id))).toEqual([[DEBIT_CARD], [SAVINGS]]) // B exactly once, A never again
    expect(await serverValue(DEBIT_CARD)).toBe('111.0000')
    expect(await serverValue(SAVINGS)).toBe('222.0000')
    expect(view.result.current.editor.isUnsaved()).toBe(false)
    // Nothing of A leaked back into the queue: a manual retry sends nothing.
    await act(async () => {
      await view.result.current.editor.saveNow()
    })
    expect(calls).toHaveLength(2)
  })

  it('a rejected row is not re-sent after a failed discard', async () => {
    const view = await ready()
    const calls: Input[][] = []
    mockApi.upsertItems = async (_id, inputs) => {
      calls.push(inputs)
      throw new ApiError(422, { detail: 'Server says no' })
    }
    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    await settle(400)
    await settle(0)
    expect(view.result.current.editor.rowErrors[DEBIT_CARD]).toBeDefined()
    await act(async () => {
      await view.result.current.editor
        .discard(async () => {
          throw new Error('delete failed')
        })
        .catch(() => undefined)
    })
    await settle(2000)
    expect(calls).toHaveLength(1)
    expect(view.result.current.editor.rowErrors[DEBIT_CARD]).toBeDefined()
  })

  it('a successful discard after a transiently failed save leaves nothing queued and no failed status', async () => {
    const view = await ready()
    mockApi.upsertItems = async () => {
      throw new Error('Server is down')
    }
    type(view, DEBIT_CARD, 'value', '111')
    commit(view, DEBIT_CARD, 'value')
    await settle(400)
    await settle(0)
    expect(view.result.current.editor.status.phase).toBe('error')
    expect(view.result.current.editor.isUnsaved()).toBe(true)

    await act(async () => {
      await view.result.current.editor.discard(async () => undefined)
    })
    expect(view.result.current.editor.status.phase).toBe('idle')
    expect(view.result.current.editor.hasProblems).toBe(false)
    expect(view.result.current.editor.isUnsaved()).toBe(false)
  })

  it('a save error is not a paste error: only a rejected paste clears on a blur with no text', async () => {
    const view = await ready()
    act(() => view.result.current.editor.setCellError(cellKey(DEBIT_CARD, 'value'), 'paste rejected'))
    commit(view, DEBIT_CARD, 'value') // blur with nothing typed
    expect(view.result.current.editor.errors[cellKey(DEBIT_CARD, 'value')]).toBeUndefined()

    type(view, DEBIT_CARD, 'value', 'abc')
    commit(view, DEBIT_CARD, 'value') // a parse error stays on blur
    commit(view, DEBIT_CARD, 'value')
    expect(view.result.current.editor.errors[cellKey(DEBIT_CARD, 'value')]).toMatch(/digits/)
  })
})

