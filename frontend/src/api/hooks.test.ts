// The real-API path of hooks.ts against a stubbed fetch. The suite runs with VITE_USE_MOCKS=true, so the module
// is re-imported with the switch off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Hooks = typeof import('./hooks')

let hooks: Hooks
const fetchStub = vi.fn<(req: Request) => Promise<Response>>()

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(async () => {
  vi.stubEnv('VITE_USE_MOCKS', 'false')
  vi.resetModules()
  fetchStub.mockReset()
  vi.stubGlobal('fetch', fetchStub)
  hooks = await import('./hooks')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function failure(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    return e as InstanceType<Hooks['ApiError']>
  }
  throw new Error('expected the call to fail')
}

describe('real API path', () => {
  it('is really off the mocks', () => {
    expect(hooks.USE_MOCKS).toBe(false)
  })

  it('treats 204 on DELETE as success without a body', async () => {
    fetchStub.mockResolvedValue(new Response(null, { status: 204 }))
    await expect(hooks.deleteSnapshot(7)).resolves.toBeUndefined()
    const req = fetchStub.mock.calls[0][0]
    expect(req.method).toBe('DELETE')
    expect(new URL(req.url).pathname).toBe('/api/snapshots/7')
  })

  it('turns a 409 string detail into an ApiError with that message', async () => {
    fetchStub.mockResolvedValue(json(409, { detail: 'The date must be after the latest final snapshot' }))
    const e = await failure(hooks.createSnapshot({ date: '2026-01-01' }))
    expect(e.status).toBe(409)
    expect(e.message).toBe('The date must be after the latest final snapshot')
  })

  it('turns a 422 validation array into a readable message and keeps the detail', async () => {
    const detail = [{ loc: ['body', 0, 'value_ccy'], msg: 'Too many decimal places', type: 'x' }]
    fetchStub.mockResolvedValue(json(422, { detail }))
    const e = await failure(hooks.upsertItems(1, [{ position_id: 1, value_ccy: '1.23456' }]))
    expect(e.status).toBe(422)
    expect(e.message).toBe('0.value_ccy: Too many decimal places')
    expect(e.detail).toEqual(detail)
  })

  it('survives a non-JSON 500', async () => {
    fetchStub.mockResolvedValue(new Response('Internal Server Error', { status: 500 }))
    const e = await failure(hooks.deleteItem(1, 2))
    expect(e.status).toBe(500)
    expect(e.message).toBe('Request failed (HTTP 500)')
  })

  it('reports a failed DELETE with a body', async () => {
    fetchStub.mockResolvedValue(json(404, { detail: 'Snapshot not found' }))
    const e = await failure(hooks.deleteSnapshot(1))
    expect(e.status).toBe(404)
  })

  it('sends PUT items as a JSON array of strings', async () => {
    fetchStub.mockResolvedValue(json(200, { id: 1 }))
    await hooks.upsertItems(5, [{ position_id: 3, value_ccy: '-45000' }])
    const req = fetchStub.mock.calls[0][0]
    expect(req.method).toBe('PUT')
    expect(await req.json()).toEqual([{ position_id: 3, value_ccy: '-45000' }])
  })

  it('204 on DELETE succeeds with no body; a 200 with {} succeeds too; a 200 with null is not trusted', async () => {
    fetchStub.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(hooks.deleteSnapshot(1)).resolves.toBeUndefined()

    fetchStub.mockResolvedValueOnce(json(200, {}))
    await expect(hooks.deleteSnapshot(1)).resolves.toBeUndefined()

    // A typed call that needs an object must not hand `null` to the UI.
    fetchStub.mockResolvedValueOnce(new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const e = await failure(hooks.upsertItems(1, [{ position_id: 1, value_ccy: '1' }]))
    expect(e.status).toBe(200)

    fetchStub.mockResolvedValueOnce(json(200, {}))
    await expect(hooks.deleteItem(1, 2)).resolves.toEqual({})
  })
})

