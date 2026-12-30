import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { PositionDialog } from './PositionForm'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

describe('the instrument list in the position form', () => {
  it('shows the ticker alone when the name repeats it, else "ticker, name"', async () => {
    await mockApi.createInstrument({ asset_class: 'share', ticker: 'ABCD', name: ' abcd ', ccy: 'RUB', price_source: 'manual' })
    const editing = (await mockApi.positions()).find((p) => p.id === 11)!
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PositionDialog open editing={editing} onClose={() => {}} />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(screen.getByRole('option', { name: 'ABCD' })).toBeTruthy())
    expect(screen.getByRole('option', { name: 'LBNK, Large Bank' })).toBeTruthy()
  })
})
