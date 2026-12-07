import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDataMode, setMockDelay } from '@/api/mocks'
import { ApiError } from '@/api/errors'
import { ThemeProvider } from '@/theme/ThemeProvider'
import { routes } from '@/routes'

const DESCRIPTION =
  'Everything in Wallet is deleted: the demo portfolio, its history, plans and interest, and anything you added. You start with an empty tracker. This cannot be undone.'
const BANNER = "You're looking at demo data."

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia
  setMockDelay(0)
  resetMockState()
})

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>,
  )
  return router
}

async function openDialog() {
  fireEvent.click(await screen.findByRole('button', { name: 'Remove demo data' }))
  return within(await screen.findByRole('dialog'))
}

/** Money figures on the page: amounts with thousands separators, like 3,269,671. */
function bigNumbers(text: string): string[] {
  return text.match(/\d{1,3}(?:,\d{3})+/g) ?? []
}

describe('DemoBanner', () => {
  it('shows the banner only in demo mode', async () => {
    const spy = vi.spyOn(mockApi, 'appState')
    renderAt('/history')
    await screen.findByRole('heading', { name: 'History' })
    await waitFor(() => expect(spy).toHaveBeenCalled())
    await spy.mock.results[0].value
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByText(BANNER)).toBeNull()
    cleanup()

    setMockDataMode('demo')
    renderAt('/history')
    expect(await screen.findByText(BANNER)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove demo data' })).toBeTruthy()
  })

  it('removes the demo after confirmation', async () => {
    setMockDataMode('demo')
    const router = renderAt('/history')
    let dialog = await openDialog()
    expect(dialog.getByRole('heading', { name: 'Remove demo data?' })).toBeTruthy()
    expect(dialog.getByText(DESCRIPTION)).toBeTruthy()

    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText(BANNER)).toBeTruthy()
    expect((await mockApi.snapshots()).length).toBeGreaterThan(0)

    dialog = await openDialog()
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(router.state.location.pathname).toBe('/')
    expect(await mockApi.snapshots()).toEqual([])
  })

  it('shows empty pages after removal', async () => {
    setMockDataMode('demo')
    const router = renderAt('/')
    const seen = async (path: string, ready: () => Promise<unknown>) => {
      await router.navigate(path)
      await ready()
      await new Promise((r) => setTimeout(r, 50))
      return bigNumbers(document.body.textContent ?? '')
    }
    const before = new Set<string>()
    await screen.findByRole('button', { name: 'Remove demo data' })
    await waitFor(() => expect(bigNumbers(document.body.textContent ?? '').length).toBeGreaterThan(0))
    bigNumbers(document.body.textContent ?? '').forEach((n) => before.add(n))
    ;(await seen('/history', () => screen.findByRole('heading', { name: 'History' }))).forEach((n) => before.add(n))
    ;(await seen('/plan', () => screen.findByRole('heading', { name: 'Plan vs actual' }))).forEach((n) => before.add(n))
    expect(before.size).toBeGreaterThan(3)
    const noneOf = () => {
      const text = document.body.textContent ?? ''
      for (const figure of before) expect(text).not.toContain(figure)
    }

    const dialog = await openDialog()
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))

    expect(await screen.findByText('No finalized weeks yet. Start a weekly check-in and your net worth will show up here.')).toBeTruthy()
    noneOf()
    await router.navigate('/history')
    expect(await screen.findByText('No snapshots yet.')).toBeTruthy()
    noneOf()
    await router.navigate('/plan')
    expect(await screen.findByText(/No plans yet/)).toBeTruthy()
    noneOf()
    await router.navigate('/check-in')
    expect(await screen.findByRole('heading', { name: "Start this week's check-in" })).toBeTruthy()
    expect(screen.getByText('There is no final snapshot yet, so the draft starts empty.')).toBeTruthy()
    noneOf()
  })

  it('does not request the old week after removal from its page', async () => {
    setMockDataMode('demo')
    const finalId = (await mockApi.snapshots()).find((s) => s.status === 'final')!.id
    const router = renderAt(`/history/${finalId}`)
    const dialog = await openDialog()
    // Let the week's page finish loading, so only requests after the removal count.
    await new Promise((r) => setTimeout(r, 150))
    const spy = vi.spyOn(mockApi, 'snapshot')
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull())
    await new Promise((r) => setTimeout(r, 50))
    expect(spy).not.toHaveBeenCalled()
  })

  it('leaves the check-in without a leave dialog or a rate save', async () => {
    setMockDataMode('demo')
    await mockApi.createSnapshot({ date: '2027-01-10' })
    const put = vi.spyOn(mockApi, 'putFxRates')
    const router = renderAt('/check-in')
    const rate = (await screen.findAllByLabelText(/ rate$/))[0]
    fireEvent.focus(rate)
    fireEvent.change(rate, { target: { value: '12.5' } })
    const dialog = await openDialog()
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull())
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByText(/Leave with unsaved changes/i)).toBeNull()
    expect(put).not.toHaveBeenCalled()
  })

  it('lets a demo-removal navigation pass the check-in guard without saving the typed rate', async () => {
    await mockApi.createSnapshot({ date: '2027-01-10' })
    const put = vi.spyOn(mockApi, 'putFxRates')
    const router = renderAt('/check-in')
    const rate = (await screen.findAllByLabelText(/ rate$/))[0]
    fireEvent.change(rate, { target: { value: '12.5' } })
    await router.navigate('/history', { state: { demoRemoved: true } })
    await waitFor(() => expect(router.state.location.pathname).toBe('/history'))
    expect(screen.queryByText(/Leave with unsaved changes/i)).toBeNull()
    expect(put).not.toHaveBeenCalled()
  })

  it('ignores Escape while the removal is running', async () => {
    setMockDataMode('demo')
    setMockDelay(60)
    renderAt('/history')
    const dialog = await openDialog()
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))
    await dialog.findByRole('button', { name: 'Working…' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!)
    expect(screen.getByRole('dialog')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull(), { timeout: 3000 })
  })

  it('moves focus to the main content after removal', async () => {
    setMockDataMode('demo')
    renderAt('/history')
    const dialog = await openDialog()
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('main')))
  })

  it('keeps the dialog open with the error', async () => {
    setMockDataMode('demo')
    renderAt('/history')
    const dialog = await openDialog()
    vi.spyOn(mockApi, 'removeDemo').mockRejectedValue(new ApiError(409, { detail: 'There is no demo data to remove.' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))
    expect(await dialog.findByText('There is no demo data to remove.')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(BANNER)).toBeTruthy()
  })

  it('hides the banner when a refused removal shows the server is no longer in demo mode', async () => {
    setMockDataMode('demo')
    renderAt('/history')
    const dialog = await openDialog()
    setMockDataMode('own')
    fireEvent.click(dialog.getByRole('button', { name: 'Remove demo data' }))
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull())
  })

  it('has no banner while app state loads or fails', async () => {
    setMockDataMode('demo')
    const spy = vi.spyOn(mockApi, 'appState').mockRejectedValue(new ApiError(500, {}))
    renderAt('/history')
    await screen.findByRole('heading', { name: 'History' })
    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(screen.queryByText(BANNER)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove demo data' })).toBeNull()
  })
})
