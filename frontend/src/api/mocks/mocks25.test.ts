// Phase 2.5 mock endpoints must behave like the backend: cascade, 422/409/404, 502.
import { beforeEach, describe, expect, it } from 'vitest'
import { ApiError } from '../errors'
import { mockApi, resetMockState, setMockCbrDown, setMockDelay, setMockMarketDown } from './index'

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

const draft = async () => (await mockApi.createSnapshot({ date: '2026-11-21' })).id

describe('mock phase 2.5 endpoints', () => {
  it('an instrument currency change carries over to its positions and revalues the open draft', async () => {
    const id = await draft()
    const before = (await mockApi.snapshot(id)).items.find((i) => i.position_id === 11)!
    await mockApi.updateInstrument(1, { ccy: 'USD' })
    expect((await mockApi.positions()).find((p) => p.id === 11)!.ccy).toBe('USD')
    const after = (await mockApi.snapshot(id)).items.find((i) => i.position_id === 11)!
    expect(after.ccy).toBe('USD')
    expect(after.value_ccy).toBe(before.value_ccy)
    expect(after.value_base).not.toBe(before.value_base)
  })

  it('refuses a security currency change on the position, a ticker clash and an unknown instrument', async () => {
    expect(await status(mockApi.updatePosition(11, { ccy: 'USD' }))).toBe(422)
    expect(await status(mockApi.updateInstrument(2, { ticker: 'LBNK' }))).toBe(409)
    expect(await status(mockApi.updateInstrument(999, { name: 'x' }))).toBe(404)
  })

  it('refresh returns CBR rates and 502s when the bank is down, leaving rates untouched', async () => {
    await draft()
    const rates = await mockApi.refreshFxRates('2026-11-21')
    expect(rates.length).toBeGreaterThan(0)
    expect(rates.every((r) => r.source === 'cbr')).toBe(true)
    setMockCbrDown(true)
    expect(await status(mockApi.refreshFxRates('2026-11-21'))).toBe(502)
    expect(await mockApi.fxRates('2026-11-21')).toEqual(rates)
  })

  it('history by asset class is oldest first and final snapshots only', async () => {
    await draft()
    const h = await mockApi.historyByAssetClass()
    expect(h.length).toBe(91)
    expect(h[0].date < h[h.length - 1].date).toBe(true)
    expect(h.some((p) => p.date === '2026-11-21')).toBe(false)
  })

  it('a reopened week keeps its recorded currencies when a position changes currency', async () => {
    const latest = (await mockApi.snapshots())[0]
    await mockApi.reopen(latest.id, { reason: 'fix' })
    await mockApi.updatePosition(1, { ccy: 'USD' })
    expect((await mockApi.positions()).find((p) => p.id === 1)!.ccy).toBe('USD')
    const before = (await mockApi.snapshot(latest.id)).items.find((i) => i.position_id === 1)!
    expect(before.ccy).toBe('RUB')
    // Saving a row of the reopened week does not move it to the new currency either.
    const after = (await mockApi.upsertItems(latest.id, [{ position_id: 1, value_ccy: '5' }])).items.find((i) => i.position_id === 1)!
    expect(after.ccy).toBe('RUB')
    expect(after.fx_rate).toBe('1.00000000')
  })

  it('a rejected position update changes nothing (not even the name)', async () => {
    await mockApi.updatePosition(1, { name: 'Renamed' })
    expect(await status(mockApi.updatePosition(11, { name: 'Nope', ccy: 'USD' }))).toBe(422)
    expect((await mockApi.positions()).find((p) => p.id === 11)!.name).toBe('Large Bank shares')
  })
})

describe('mock price-source suggestion', () => {
  const ask = (asset_class: 'share' | 'bond' | 'fund' | 'crypto' | 'bank_cash', ticker: string, ccy: string) =>
    mockApi.suggestPriceSource({ asset_class, ticker, ccy })

  it('sends USD shares to Yahoo with the ticker, even a ticker MOEX knows', async () => {
    expect(await ask('share', 'LBNK', 'USD')).toMatchObject({ price_source: 'yahoo', external_id: 'LBNK' })
  })

  it('sends known RUB shares, funds and bonds to MOEX and a bond brings its face value', async () => {
    expect(await ask('share', 'lbnk', 'RUB')).toMatchObject({ price_source: 'moex', external_id: 'LBNK', face_value: null })
    expect(await ask('fund', 'INDXF', 'RUB')).toMatchObject({ price_source: 'moex' })
    expect(await ask('bond', 'GOVB2038', 'RUB')).toMatchObject({ price_source: 'moex', face_value: '1000.0000' })
  })

  it('looks bonds up by ISIN first and returns it as the external id, then by ticker', async () => {
    expect(await mockApi.suggestPriceSource({ asset_class: 'bond', ticker: 'OTHER', isin: 'xx0000000030', ccy: 'RUB' })).toMatchObject({ price_source: 'moex', external_id: 'XX0000000030', face_value: '1000.0000' })
    expect(await mockApi.suggestPriceSource({ asset_class: 'bond', ticker: 'CORPB30', isin: 'XX9999999999', ccy: 'RUB' })).toMatchObject({ price_source: 'moex', external_id: 'CORPB30' })
  })

  it('sends known coins to CoinGecko and everything else to manual', async () => {
    expect(await ask('crypto', 'BTC', 'USD')).toMatchObject({ price_source: 'coingecko', external_id: 'bitcoin' })
    expect(await ask('crypto', 'NOPE', 'USD')).toMatchObject({ price_source: 'manual', external_id: null })
    expect(await ask('share', 'UNKNOWN', 'RUB')).toMatchObject({ price_source: 'manual' })
    expect((await ask('share', 'UNKNOWN', 'RUB')).reason).not.toBe('')
  })

  it('502s when the market is down, except for Yahoo shares which need no lookup', async () => {
    setMockMarketDown(true)
    expect(await status(ask('share', 'LBNK', 'RUB'))).toBe(502)
    expect(await status(ask('crypto', 'BTC', 'USD'))).toBe(502)
    expect(await status(ask('share', 'ABCD', 'USD'))).toBe(200)
    resetMockState()
    expect(await status(ask('share', 'LBNK', 'RUB'))).toBe(200)
  })
})
