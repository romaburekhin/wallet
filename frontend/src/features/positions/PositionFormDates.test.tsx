import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { PositionDialog } from './PositionForm'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

async function renderEdit(positionId: number, ready = 'Maturity (optional)') {
  const position = (await mockApi.positions()).find((p) => p.id === positionId)!
  const onClose = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <PositionDialog open editing={position} onClose={onClose} />
    </QueryClientProvider>,
  )
  await screen.findByLabelText(ready)
  return onClose
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } })
const bond = async (id: number) => (await mockApi.instruments('bond')).find((i) => i.id === id)!

async function save(onClose: () => void) {
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
}

describe('bond dates in the position form', () => {
  it('shows the stored dates and sends nothing about them when untouched', async () => {
    const spy = vi.spyOn(mockApi, 'updateInstrument')
    const onClose = await renderEdit(13)
    expect(input('Maturity (optional)').value).toBe('2034-03-07')
    expect(input('Put option (optional)').value).toBe('2027-03-17')
    expect(input('Call option (optional)').value).toBe('')
    expect(screen.queryByRole('button', { name: 'Use MOEX dates' })).toBeNull()
    await save(onClose)
    expect(spy).not.toHaveBeenCalled()
  })

  it('sends only the changed dates, an emptied one as null, and they become manual', async () => {
    const spy = vi.spyOn(mockApi, 'updateInstrument')
    const onClose = await renderEdit(13)
    type('Put option (optional)', '')
    type('Call option (optional)', '2029-01-10')
    expect(screen.getByText(/Dates you edit become manual/)).toBeTruthy()
    await save(onClose)
    expect(spy).toHaveBeenCalledWith(3, { put_date: null, call_date: '2029-01-10' })
    expect(await bond(3)).toMatchObject({ put_date: null, call_date: '2029-01-10', maturity_date: '2034-03-07', dates_manual: true })
  })

  it('hands manual dates back to MOEX with dates_manual: false', async () => {
    await mockApi.updateInstrument(3, { put_date: '2029-05-05' })
    const spy = vi.spyOn(mockApi, 'updateInstrument')
    const onClose = await renderEdit(13)
    type('Maturity (optional)', '2035-01-01')
    fireEvent.click(screen.getByRole('button', { name: 'Use MOEX dates' }))
    // The typed date is dropped: the request must not make the dates manual again.
    expect(input('Maturity (optional)').value).toBe('2034-03-07')
    expect(screen.getByText(/MOEX dates return on the next price refresh/)).toBeTruthy()
    await save(onClose)
    expect(spy).toHaveBeenCalledWith(3, { dates_manual: false })
  })

  it('offers no MOEX dates for a bond priced by hand', async () => {
    await renderEdit(14)
    expect(screen.getByText(/Entered by hand/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use MOEX dates' })).toBeNull()
  })

  it.each(['Maturity', 'Put option', 'Call option'])('rejects a %s before 1990, as a two-digit year gives', async (name) => {
    const spy = vi.spyOn(mockApi, 'updateInstrument')
    const positionSpy = vi.spyOn(mockApi, 'updatePosition')
    const onClose = await renderEdit(13)
    type(`${name} (optional)`, '0027-03-17')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect((await screen.findByRole('alert')).textContent).toBe(`${name}: the date is before 1990. Type the year with four digits.`)
    expect(spy).not.toHaveBeenCalled()
    expect(positionSpy).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('accepts a past date from 1990 on', async () => {
    const onClose = await renderEdit(13)
    type('Put option (optional)', '1990-01-01')
    await save(onClose)
    expect((await bond(3)).put_date).toBe('1990-01-01')
  })

  it('does not save while a date is half typed', async () => {
    const spy = vi.spyOn(mockApi, 'updateInstrument')
    const onClose = await renderEdit(13)
    // jsdom never reports badInput itself.
    Object.defineProperty(input('Put option (optional)'), 'validity', { value: { badInput: true } })
    type('Put option (optional)', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Finish the date or clear the field.')
    expect(spy).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('forgets "Use MOEX dates" once the price source is no longer MOEX', async () => {
    await mockApi.updateInstrument(3, { put_date: '2029-05-05' })
    const spy = vi.spyOn(mockApi, 'updateInstrument')
    const onClose = await renderEdit(13)
    fireEvent.click(screen.getByRole('button', { name: 'Use MOEX dates' }))
    fireEvent.change(screen.getByLabelText('Price source'), { target: { value: 'manual' } })
    expect(screen.queryByText(/MOEX dates return/)).toBeNull()
    expect(screen.getByText(/Entered by hand/)).toBeTruthy()
    await save(onClose)
    expect(spy).toHaveBeenCalledWith(3, { price_source: 'manual' })
  })

  it('has no date fields for a share and sends no date keys', async () => {
    const spy = vi.spyOn(mockApi, 'updateInstrument')
    const onClose = await renderEdit(11, 'Instrument name')
    expect(screen.queryByLabelText(/^(Maturity|Put option|Call option)/)).toBeNull()
    type('Instrument name', 'Large Bank plc')
    await save(onClose)
    expect(spy).toHaveBeenCalledWith(1, { name: 'Large Bank plc' })
  })

  it('has no date inputs on the new-instrument form', async () => {
    await renderEdit(13)
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'new' } })
    expect(screen.queryByLabelText('Maturity (optional)')).toBeNull()
  })
})

const DATE = 'Maturity date (optional)'
const deposit = async (name: string) => (await mockApi.positions()).find((p) => p.name === name)!
const assetClass = (value: string) => fireEvent.change(screen.getByLabelText('Asset class'), { target: { value } })

function renderAdd() {
  const onClose = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <PositionDialog open editing={undefined} defaultClass="deposit" onClose={onClose} />
    </QueryClientProvider>,
  )
  type('Name', 'Term deposit')
  return onClose
}

async function add(onClose: () => void) {
  fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
}

describe('the maturity date of a deposit in the position form', () => {
  it('creates a deposit with the typed date', async () => {
    const spy = vi.spyOn(mockApi, 'createPosition')
    const onClose = renderAdd()
    expect(input(DATE).max).toBe('9999-12-31')
    type(DATE, '2027-09-01')
    await add(onClose)
    expect(spy.mock.calls[0][0]).toMatchObject({ asset_class: 'deposit', maturity_date: '2027-09-01' })
    expect((await deposit('Term deposit')).maturity_date).toBe('2027-09-01')
  })

  it('creates a deposit without a date as null', async () => {
    const spy = vi.spyOn(mockApi, 'createPosition')
    await add(renderAdd())
    expect(spy.mock.calls[0][0].maturity_date).toBeNull()
  })

  it('sends no date for another class, and drops what was typed when the class is switched', async () => {
    const spy = vi.spyOn(mockApi, 'createPosition')
    const onClose = renderAdd()
    type(DATE, '2027-09-01')
    assetClass('cash')
    expect(screen.queryByLabelText(DATE)).toBeNull()
    assetClass('deposit')
    expect(input(DATE).value).toBe('')
    assetClass('cash')
    await add(onClose)
    expect(spy.mock.calls[0][0]).not.toHaveProperty('maturity_date')
  })

  it('does not send an untouched date', async () => {
    const spy = vi.spyOn(mockApi, 'updatePosition')
    const onClose = await renderEdit(2, DATE)
    expect(input(DATE).value).toBe('2027-06-15')
    await save(onClose)
    expect(spy.mock.calls[0][1]).not.toHaveProperty('maturity_date')
  })

  it.each([
    ['a changed date', '2028-01-31', '2028-01-31'],
    ['an emptied date as null', '', null],
    ['a past date from 1990 on', '1990-01-01', '1990-01-01'],
  ])('sends %s', async (_, typed, sent) => {
    const spy = vi.spyOn(mockApi, 'updatePosition')
    const onClose = await renderEdit(2, DATE)
    type(DATE, typed)
    await save(onClose)
    expect(spy.mock.calls[0][1].maturity_date).toBe(sent)
    expect((await deposit('Savings account')).maturity_date).toBe(sent)
  })

  it('sends no date when the deposit is reclassified, and the server clears it', async () => {
    const spy = vi.spyOn(mockApi, 'updatePosition')
    const onClose = await renderEdit(2, DATE)
    type(DATE, '2028-01-31')
    assetClass('cash')
    await save(onClose)
    expect(spy.mock.calls[0][1]).not.toHaveProperty('maturity_date')
    expect((await deposit('Savings account')).maturity_date).toBeNull()
  })

  it('goes back to the stored date when the class is switched away and back', async () => {
    const spy = vi.spyOn(mockApi, 'updatePosition')
    const onClose = await renderEdit(2, DATE)
    type(DATE, '2028-01-31')
    assetClass('cash')
    assetClass('deposit')
    expect(input(DATE).value).toBe('2027-06-15')
    await save(onClose)
    expect(spy.mock.calls[0][1]).not.toHaveProperty('maturity_date')
  })

  it.each([
    ['a date before 1990', '0027-03-17', 'Maturity date: the date is before 1990. Type the year with four digits.'],
    ['a half-typed date', '', 'Finish the date or clear the field.'],
  ])('rejects %s', async (_, typed, message) => {
    const spy = vi.spyOn(mockApi, 'updatePosition')
    const onClose = await renderEdit(2, DATE)
    // jsdom never reports badInput itself.
    if (typed === '') Object.defineProperty(input(DATE), 'validity', { value: { badInput: true } })
    type(DATE, typed)
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(spy).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('rejects an early date on a new deposit too', async () => {
    const spy = vi.spyOn(mockApi, 'createPosition')
    renderAdd()
    type(DATE, '0027-03-17')
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/before 1990/)
    expect(spy).not.toHaveBeenCalled()
  })

  it('is refused by the mock server for another class', async () => {
    await expect(mockApi.updatePosition(1, { maturity_date: '2027-01-01' })).rejects.toMatchObject({ status: 422 })
    await expect(mockApi.createPosition({ name: 'Wallet', asset_class: 'cash', ccy: 'RUB', maturity_date: '2027-01-01', return_pct: 100 })).rejects.toMatchObject({ status: 422 })
  })
})
