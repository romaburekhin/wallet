import { beforeEach, describe, expect, it } from 'vitest'
import { ApiError } from '../errors'
import { mockApi, resetMockState, setMockDelay } from './index'

beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const failure = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (e) {
    return e as ApiError
  }
  throw new Error('expected a rejection')
}

describe('mock renameInstitution', () => {
  it('renames the bank on every position and reports the count', async () => {
    expect(await mockApi.renameInstitution({ from_name: 'Everyday Bank', to_name: '  Daily Bank ' })).toEqual({ updated: 2 })
    const banks = (await mockApi.positions()).filter((p) => p.institution === 'Daily Bank').map((p) => p.id)
    expect(banks.sort()).toEqual([1, 10])
  })

  it('merges onto an existing bank when no position collides', async () => {
    expect(await mockApi.renameInstitution({ from_name: 'Alipay', to_name: 'Wise' })).toEqual({ updated: 1 })
    expect((await mockApi.positions()).find((p) => p.id === 5)!.institution).toBe('Wise')
  })

  it('does nothing for the same name, and only the exact (name, currency) at the target bank collides', async () => {
    expect(await mockApi.renameInstitution({ from_name: 'Wise', to_name: 'Wise' })).toEqual({ updated: 0 })
    // The same name in another currency at the target bank is not a collision either.
    await mockApi.createPosition({ name: 'Euro account', asset_class: 'bank_cash', ccy: 'USD', institution: 'Wise Europe', return_pct: 100 })
    expect(await mockApi.renameInstitution({ from_name: 'Wise', to_name: 'Wise Europe' })).toEqual({ updated: 1 })
  })

  it('answers 404 for an unknown bank', async () => {
    const e = await failure(() => mockApi.renameInstitution({ from_name: 'Nowhere', to_name: 'Somewhere' }))
    expect(e.status).toBe(404)
  })

  it('answers 409 and writes nothing when two positions would collide on (name, bank, currency)', async () => {
    await mockApi.createPosition({ name: 'Debit card', asset_class: 'bank_cash', ccy: 'RUB', institution: 'Other Bank', return_pct: 100 })
    const e = await failure(() => mockApi.renameInstitution({ from_name: 'Other Bank', to_name: 'Everyday Bank' }))
    expect(e.status).toBe(409)
    expect((await mockApi.positions()).filter((p) => p.institution === 'Other Bank')).toHaveLength(1)
  })
})

describe('mock updatePosition with instrument_id', () => {
  it('points the position at another instrument and keeps its draft row numbers', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    const before = draft.items.find((i) => i.position_id === 11)!
    const updated = await mockApi.updatePosition(11, { instrument_id: 2 })
    expect(updated.instrument_id).toBe(2)
    const after = (await mockApi.snapshot(draft.id)).items.find((i) => i.position_id === 11)!
    expect([after.qty, after.price]).toEqual([before.qty, before.price])
  })

  it('rejects an unknown instrument (404) and one of another class or currency (422)', async () => {
    expect((await failure(() => mockApi.updatePosition(11, { instrument_id: 999 }))).status).toBe(404)
    expect((await failure(() => mockApi.updatePosition(11, { instrument_id: 4 }))).status).toBe(422)
    expect((await failure(() => mockApi.updatePosition(11, { instrument_id: 3 }))).status).toBe(422) // a bond, same currency
    expect((await mockApi.positions()).find((p) => p.id === 11)!.instrument_id).toBe(1)
  })
})
