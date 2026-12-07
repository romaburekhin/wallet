import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { resetMockState, setMockDelay } from '@/api/mocks'
import { ThemeProvider } from '@/theme/ThemeProvider'
import { routes } from './routes'

afterEach(cleanup)
beforeEach(() => {
  // jsdom has no matchMedia; the theme provider reads it.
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

describe('routes and sidebar', () => {
  it('redirects /positions to /check-in', async () => {
    const router = renderAt('/positions')
    await screen.findByRole('heading', { name: 'Weekly check-in' })
    expect(router.state.location.pathname).toBe('/check-in')
  })

  it('has no Positions item in the sidebar', async () => {
    renderAt('/check-in')
    const nav = within(await screen.findByRole('navigation'))
    expect(nav.getByRole('link', { name: 'Check-in' })).toBeTruthy()
    expect(nav.queryByRole('link', { name: 'Positions' })).toBeNull()
    expect(nav.getAllByRole('link').map((a) => a.textContent)).toEqual(['Dashboard', 'Check-in', 'History', 'Plan vs actual', 'Settings'])
  })
})
