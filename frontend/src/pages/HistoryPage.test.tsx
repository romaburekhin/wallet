import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/errors'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { formatDate } from '@/lib/money'
import { HistoryPage } from './HistoryPage'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const router = createMemoryRouter(
    [
      { path: 'history/:id?', element: <><Where /><HistoryPage /></> },
      { path: 'check-in', element: <Where /> },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, invalidate }
}

/** Final weeks, newest first. */
const finals = async () => (await mockApi.snapshots()).filter((s) => s.status === 'final')
const pathname = () => screen.getByTestId('where').textContent

describe('History: reopen', () => {
  it('reopens right away with the fixed reason and goes to the check-in, with no dialog', async () => {
    const [latest] = await finals()
    const reopen = vi.spyOn(mockApi, 'reopen')
    renderAt(`/history/${latest.id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(reopen).toHaveBeenCalledWith(latest.id, { reason: 'Reopened from History' }))
    await waitFor(() => expect(pathname()).toBe('/check-in'))
    expect((await mockApi.snapshots()).find((s) => s.id === latest.id)!.status).toBe('draft')
    expect(screen.queryByLabelText('Reason')).toBeNull()
  })

  it('shows a failed reopen inline and stays on the page', async () => {
    const [latest] = await finals()
    const real = mockApi.reopen
    mockApi.reopen = async () => {
      throw new ApiError(409, { detail: 'Another week is already open' })
    }
    try {
      renderAt(`/history/${latest.id}`)
      fireEvent.click(await screen.findByRole('button', { name: 'Reopen' }))
      expect((await screen.findByRole('alert')).textContent).toMatch(/Another week is already open/)
      expect(pathname()).toBe(`/history/${latest.id}`)
    } finally {
      mockApi.reopen = real
    }
  })
})

describe('History: delete', () => {
  it('offers Delete next to Reopen on a final week, not on a draft', async () => {
    const [latest] = await finals()
    renderAt(`/history/${latest.id}`)
    expect(await screen.findByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeTruthy()
    cleanup()
    const draft = await mockApi.createSnapshot({ date: '2099-01-04' })
    renderAt(`/history/${draft.id}`)
    await screen.findByRole('link', { name: 'Continue check-in' })
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })

  it('asks first, with Cancel focused, and Cancel deletes nothing', async () => {
    const list = await finals()
    renderAt(`/history/${list[0].id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog', { name: `Delete ${formatDate(list[0].date)}?` })
    expect(dialog.textContent).toContain('The week and all its rows are removed for good. This cannot be undone.')
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' })))
    expect(within(dialog).getByRole('button', { name: 'Delete' }).className).toContain('bg-negative')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await finals()).length).toBe(list.length)
    expect(pathname()).toBe(`/history/${list[0].id}`)
  })

  it('deletes on confirm, selects the nearest remaining week and reloads everything derived from snapshots', async () => {
    const list = await finals()
    const { invalidate } = renderAt(`/history/${list[0].id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    // The next older week is shown, the deleted one is gone from the list.
    await waitFor(() => expect(pathname()).toBe(`/history/${list[1].id}`))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await finals()).map((s) => s.id)).toEqual(list.slice(1).map((s) => s.id))
    expect(await screen.findByRole('heading', { level: 2, name: formatDate(list[1].date) })).toBeTruthy()
    expect(screen.queryByRole('link', { name: new RegExp(formatDate(list[0].date)) })).toBeNull()
    const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey))
    for (const key of [['snapshots'], ['history', 'by-asset-class'], ['history', 'invest-portfolio'], ['history', 'invest-by-asset'], ['plans'], ['fx-series']]) {
      expect(keys).toContain(JSON.stringify(key))
    }
  })

  it('deleting the oldest week selects its newer neighbour', async () => {
    const list = await finals()
    const oldest = list[list.length - 1]
    renderAt(`/history/${oldest.id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(pathname()).toBe(`/history/${list[list.length - 2].id}`))
  })

  it('shows a failed delete inline in the dialog and keeps the week', async () => {
    const list = await finals()
    const real = mockApi.deleteSnapshot
    mockApi.deleteSnapshot = async () => {
      throw new ApiError(500, { detail: 'The database said no' })
    }
    try {
      renderAt(`/history/${list[0].id}`)
      fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
      const dialog = await screen.findByRole('dialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
      expect((await within(dialog).findByRole('alert')).textContent).toMatch(/The database said no/)
      expect(screen.getByRole('dialog')).toBeTruthy()
      expect(pathname()).toBe(`/history/${list[0].id}`)
      expect((await finals()).length).toBe(list.length)
    } finally {
      mockApi.deleteSnapshot = real
    }
  })
})
