// The mocks must reject what the backend rejects, so mock-based tests would catch the same mistakes.
import { beforeEach, describe, expect, it } from 'vitest'
import { ApiError } from '../errors'
import { mockApi, resetMockState, setMockDelay } from './index'

beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

async function status(p: Promise<unknown>): Promise<number> {
  try {
    await p
  } catch (e) {
    if (e instanceof ApiError) return e.status
    throw e
  }
  return 200
}

async function draft() {
  return (await mockApi.createSnapshot({ date: '2026-11-21' })).id
}

describe('mock upsert_items validation', () => {
  it.each([
    ['too many places on a balance', { position_id: 1, value_ccy: '1.23456' }],
    ['too many places on a price', { position_id: 11, qty: '1', price: '0.123456789' }],
    ['too many places on a qty', { position_id: 11, qty: '0.000000001', price: '1' }],
    ['a negative qty', { position_id: 11, qty: '-1', price: '1' }],
    ['a negative price', { position_id: 11, qty: '1', price: '-1' }],
    ['a positive liability', { position_id: 9, value_ccy: '45000' }],
    ['an unknown position', { position_id: 9999, value_ccy: '1' }],
    ['a priced row without price', { position_id: 11, qty: '1' }],
    ['a balance row without value', { position_id: 1 }],
    ['too many integer digits', { position_id: 1, value_ccy: '12345678901234567' }],
  ])('rejects %s with 422', async (_name, input) => {
    const id = await draft()
    expect(await status(mockApi.upsertItems(id, [input]))).toBe(422)
  })

  it('rejects a duplicate position_id in one batch', async () => {
    const id = await draft()
    expect(await status(mockApi.upsertItems(id, [{ position_id: 1, value_ccy: '1' }, { position_id: 1, value_ccy: '2' }]))).toBe(422)
  })

  it('is all-or-nothing: one bad row leaves the good one unsaved', async () => {
    const id = await draft()
    const before = (await mockApi.snapshot(id)).items.find((i) => i.position_id === 2)!.value_ccy
    await status(mockApi.upsertItems(id, [{ position_id: 2, value_ccy: '5' }, { position_id: 1, value_ccy: '1.23456' }]))
    expect((await mockApi.snapshot(id)).items.find((i) => i.position_id === 2)!.value_ccy).toBe(before)
  })

  it('accepts a negative liability and stores prices with 8 places', async () => {
    const id = await draft()
    const d = await mockApi.upsertItems(id, [{ position_id: 9, value_ccy: '-45000' }, { position_id: 11, qty: '2', price: '0.12345678' }])
    expect(d.items.find((i) => i.position_id === 9)!.value_ccy).toBe('-45000.0000')
    expect(d.items.find((i) => i.position_id === 11)!.price).toBe('0.12345678')
  })

  it('rounds value_base half-up to the kopeck', async () => {
    const id = await draft()
    await mockApi.putFxRates('2026-11-21', [{ ccy: 'USD', rate_to_base: '100.5' }])
    const d = await mockApi.upsertItems(id, [{ position_id: 3, value_ccy: '0.0100' }]) // 1.005 -> 1.01
    expect(d.items.find((i) => i.position_id === 3)!.value_base).toBe('1.0100')
  })

  it('refuses edits on a final snapshot with 409', async () => {
    const latest = (await mockApi.snapshots())[0]
    expect(await status(mockApi.upsertItems(latest.id, [{ position_id: 1, value_ccy: '1' }]))).toBe(409)
  })
})

describe('mock snapshot lifecycle rules', () => {
  it('answers 409 when the date is not after the latest final snapshot', async () => {
    expect(await status(mockApi.createSnapshot({ date: '2026-11-14' }))).toBe(409)
    expect(await status(mockApi.createSnapshot({ date: '2026-11-07' }))).toBe(409)
  })

  it('answers 409 for a second draft', async () => {
    await draft()
    expect(await status(mockApi.createSnapshot({ date: '2026-11-28' }))).toBe(409)
  })

  it('copies from the latest final snapshot that has position rows', async () => {
    const id = await draft()
    const d = await mockApi.snapshot(id)
    expect(d.items.every((i) => i.position_id !== null)).toBe(true)
    expect(d.items.length).toBeGreaterThan(5)
  })

  it('cannot reopen a per-class legacy snapshot, but can reopen the imported full one', async () => {
    const list = await mockApi.snapshots()
    const oldest = list[list.length - 1]
    expect(await status(mockApi.reopen(oldest.id, { reason: 'x' }))).toBe(409)
    const latest = list[0]
    expect((await mockApi.snapshot(latest.id)).source).toBe('legacy_import')
    expect(await status(mockApi.reopen(latest.id, { reason: 'fix' }))).toBe(200)
  })

  it('answers 409 when putting rates on a date with a final snapshot', async () => {
    expect(await status(mockApi.putFxRates('2026-11-14', [{ ccy: 'USD', rate_to_base: '90' }]))).toBe(409)
  })

  it('rejects rates with too many places or zero', async () => {
    expect(await status(mockApi.putFxRates('2026-11-21', [{ ccy: 'USD', rate_to_base: '90.123456789' }]))).toBe(422)
    expect(await status(mockApi.putFxRates('2026-11-21', [{ ccy: 'USD', rate_to_base: '0' }]))).toBe(422)
  })
})

describe('mock reopened snapshots validate by the item class', () => {
  it('lets a reopened row keep its historical class after the position was reclassified', async () => {
    const latest = (await mockApi.snapshots())[0]
    await mockApi.reopen(latest.id, { reason: 'fix' })
    await mockApi.updatePosition(11, { asset_class: 'bank_cash' }) // was a share
    // Reopened: the item is still a share, so qty and price are required and accepted.
    expect(await status(mockApi.upsertItems(latest.id, [{ position_id: 11, qty: '1', price: '2' }]))).toBe(200)
    expect(await status(mockApi.upsertItems(latest.id, [{ position_id: 11, value_ccy: '5' }]))).toBe(422)
  })

  it('validates a new draft against the position class', async () => {
    const id = await draft()
    await mockApi.updatePosition(11, { asset_class: 'bank_cash' })
    expect(await status(mockApi.upsertItems(id, [{ position_id: 11, value_ccy: '5' }]))).toBe(200)
    expect(await status(mockApi.upsertItems(id, [{ position_id: 11, qty: '1', price: '2' }]))).toBe(422)
  })
})

describe('mock position default for in_invest_portfolio', () => {
  it.each([
    ['bond', 'USD', true],
    ['bond', 'RUB', true],
    ['deposit', 'RUB', true],
    ['deposit', 'USD', false],
    ['share', 'RUB', true],
    ['share', 'USD', false],
    ['bank_cash', 'RUB', false],
  ] as const)('%s in %s -> %s when omitted', async (asset_class, ccy, expected) => {
    const p = await mockApi.createPosition({ name: `T ${asset_class} ${ccy}`, asset_class, ccy, return_pct: 100 })
    expect(p.in_invest_portfolio).toBe(expected)
  })

  it('an explicit value or null is respected / defaulted', async () => {
    expect((await mockApi.createPosition({ name: 'A', asset_class: 'bond', ccy: 'RUB', in_invest_portfolio: false, return_pct: 100 })).in_invest_portfolio).toBe(false)
    expect((await mockApi.createPosition({ name: 'B', asset_class: 'bond', ccy: 'RUB', in_invest_portfolio: null, return_pct: 100 })).in_invest_portfolio).toBe(true)
  })
})

describe('mock issue messages', () => {
  it('format money like the server: base currency, symbol, separators, whole units, signed delta', async () => {
    const id = await draft()
    const detail = await mockApi.upsertItems(id, [{ position_id: 1, value_ccy: '-1234.56' }])
    const negative = detail.issues.find((i) => i.code === 'negative_balance' && i.position_id === 1)!
    expect(negative.message).toMatch(/ has a negative balance \(-₽1,235\)\.$/)
    const big = await mockApi.upsertItems(id, [{ position_id: 1, value_ccy: '5000000' }])
    const large = big.issues.find((i) => i.code === 'large_change' && i.position_id === 1)!
    expect(large.message).toMatch(/ changed by \+₽[\d,]+ since the previous snapshot \(₽[\d,]+ to ₽5,000,000\)\.$/)
    expect(large.message).not.toMatch(/\.\d\d/)
  })
})

describe('bond dates', () => {
  it('computes the next date like the server and keeps the PATCH rules', async () => {
    resetMockState()
    const patched = await mockApi.updateInstrument(3, { put_date: null })
    expect(patched).toMatchObject({ dates_manual: true, next_date: '2034-03-07', next_date_kind: 'maturity' })
    expect((await mockApi.updateInstrument(3, { dates_manual: false })).dates_manual).toBe(false)
    await expect(mockApi.updateInstrument(1, { maturity_date: '2030-01-01' })).rejects.toThrow()
  })
})
