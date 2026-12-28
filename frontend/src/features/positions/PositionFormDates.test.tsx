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

async function renderEdit(positionId: number) {
  const position = (await mockApi.positions()).find((p) => p.id === positionId)!
  const onClose = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <PositionDialog open editing={position} onClose={onClose} />
    </QueryClientProvider>,
  )
  await screen.findByLabelText('Maturity (optional)')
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

  it('has no date inputs on the new-instrument form', async () => {
    await renderEdit(13)
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'new' } })
    expect(screen.queryByLabelText('Maturity (optional)')).toBeNull()
  })
})
