import { beforeEach, describe, expect, it } from 'vitest'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { decimalSum } from '@/lib/money'

beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const newWeek = () => mockApi.createSnapshot({ date: '2026-11-21' })
const rowOf = async (id: number, position = 8) => (await mockApi.snapshot(id)).items.find((i) => i.position_id === position)!

describe('mock return share', () => {
  it('copies the share to a new week and rounds value_base once, half up, to the kopeck', async () => {
    const week = await newWeek()
    await mockApi.upsertItems(week.id, [{ position_id: 8, value_ccy: '0.0150' }])
    await mockApi.updatePosition(8, { return_pct: 33 })
    // 0.015 x 33% = 0.00495: rounding the full amount first would give 0.0066 -> 0.01.
    expect((await rowOf(week.id)).value_base).toBe('0.0000')
    await mockApi.upsertItems(week.id, [{ position_id: 8, value_ccy: '100.05' }])
    expect(await rowOf(week.id)).toMatchObject({ return_pct: 33, value_ccy: '100.0500', value_base: '33.0200' })
  })

  it('counts the share in every total, by_currency.value_ccy included', async () => {
    const week = await newWeek()
    await mockApi.updatePosition(8, { return_pct: 0 })
    const d = await mockApi.snapshot(week.id)
    expect(d.items.find((i) => i.position_id === 8)!.value_base).toBe('0.0000')
    expect(d.by_asset_class.find((c) => c.asset_class === 'receivable')!.value_base).toBe('0.0000')
    const rub = d.items.filter((i) => i.ccy === 'RUB' && i.position_id !== 8).map((i) => i.value_ccy)
    expect(d.by_currency.find((c) => c.ccy === 'RUB')!.value_ccy).toBe(decimalSum(rub))
  })

  it('refuses a share on another class, outside 0..100 or null', async () => {
    await expect(mockApi.updatePosition(1, { return_pct: 50 })).rejects.toMatchObject({ status: 422 })
    await expect(mockApi.updatePosition(8, { return_pct: 101 })).rejects.toMatchObject({ status: 422 })
    await expect(mockApi.updatePosition(8, { return_pct: null })).rejects.toMatchObject({ status: 422 })
    await expect(mockApi.createPosition({ name: 'W', asset_class: 'cash', ccy: 'RUB', return_pct: 50 })).rejects.toMatchObject({ status: 422 })
  })

  it('a reopened week keeps its share on a balance edit, takes a sent one, and discard restores it', async () => {
    const latest = (await mockApi.snapshots())[0]
    await mockApi.updatePosition(8, { return_pct: 30 })
    expect((await rowOf(latest.id)).return_pct).toBe(80) // final weeks never change
    await mockApi.reopen(latest.id, { reason: 'fix' })
    await mockApi.upsertItems(latest.id, [{ position_id: 8, value_ccy: '1000' }])
    expect(await rowOf(latest.id)).toMatchObject({ return_pct: 80, value_base: '800.0000' })
    await mockApi.updatePosition(8, { return_pct: 30 }) // the value the position already has
    expect(await rowOf(latest.id)).toMatchObject({ return_pct: 30, value_base: '300.0000' })
    await mockApi.deleteSnapshot(latest.id)
    expect((await rowOf(latest.id)).return_pct).toBe(80)
  })

  it('reclassifying sets the position back to 100, and the draft row with it', async () => {
    const week = await newWeek()
    await mockApi.upsertItems(week.id, [{ position_id: 8, value_ccy: '1000' }])
    const p = await mockApi.updatePosition(8, { asset_class: 'cash' })
    expect(p.return_pct).toBe(100)
    expect(await rowOf(week.id)).toMatchObject({ asset_class: 'cash', return_pct: 100, value_base: '1000.0000' })
  })
})
