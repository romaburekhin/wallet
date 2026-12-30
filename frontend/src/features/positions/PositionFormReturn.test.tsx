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

async function open(positionId?: number) {
  const editing = (await mockApi.positions()).find((p) => p.id === positionId)
  const onClose = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <PositionDialog open editing={editing} onClose={onClose} />
    </QueryClientProvider>,
  )
  await screen.findByLabelText('Name')
  return onClose
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } })
const pickClass = (value: string) => fireEvent.change(screen.getByLabelText('Asset class'), { target: { value } })
const submit = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('Return % in the position form', () => {
  it('is offered for a receivable only, 100 by default, and sent on create', async () => {
    const spy = vi.spyOn(mockApi, 'createPosition')
    const onClose = await open()
    expect(screen.queryByLabelText('Return %')).toBeNull()
    pickClass('receivable')
    expect(input('Return %').value).toBe('100')
    type('Name', 'Loan to Sam')
    type('Return %', '40')
    submit('Add position')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(spy.mock.calls[0][0]).toMatchObject({ asset_class: 'receivable', return_pct: 40 })
  })

  it('never sends anything but 100 for another class, and starts over when the class changes', async () => {
    const spy = vi.spyOn(mockApi, 'createPosition')
    const onClose = await open()
    pickClass('receivable')
    type('Return %', '40')
    pickClass('cash')
    type('Name', 'Envelope')
    submit('Add position')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(spy.mock.calls[0][0].return_pct).toBe(100)
  })

  it('refuses a value that is not a whole number from 0 to 100', async () => {
    const spy = vi.spyOn(mockApi, 'updatePosition')
    await open(8)
    type('Return %', '150')
    submit('Save changes')
    expect(screen.getByText('Return % must be a whole number from 0 to 100.')).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
  })

  it.each([
    ['80', undefined],
    ['0', 0],
    ['', 100],
  ])('on edit sends %j only when it changed', async (typed, sent) => {
    const spy = vi.spyOn(mockApi, 'updatePosition')
    const onClose = await open(8)
    expect(input('Return %').value).toBe('80')
    type('Return %', typed)
    submit('Save changes')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(spy.mock.calls[0][1].return_pct).toBe(sent)
  })

  it('starts over from the stored value after a trip through another class', async () => {
    await open(8)
    type('Return %', '5')
    pickClass('cash')
    expect(screen.queryByLabelText('Return %')).toBeNull()
    pickClass('receivable')
    expect(input('Return %').value).toBe('80')
  })
})
