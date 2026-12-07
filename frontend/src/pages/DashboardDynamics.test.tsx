import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { resetMockState, setMockDelay } from '@/api/mocks'
import { MemoryRouter } from 'react-router-dom'
import { DashboardPage } from './DashboardPage'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderDashboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><DashboardPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const FULL = 'Value by asset class over time, liabilities below zero'
const PERCENT = 'Share of total assets by asset class over time'

/** The chart starts in percent; most tests below are about the amount view. */
async function renderAmountDashboard() {
  renderDashboard()
  await screen.findByRole('img', { name: PERCENT })
  fireEvent.click(within(screen.getByRole('group', { name: 'Chart units' })).getByRole('button', { name: 'Show in rubles' }))
  await screen.findByRole('img', { name: FULL })
}

/** The Whole portfolio button of the Dynamics card (the Weekly change card has its own). */
const wholePortfolio = () => within(screen.getByRole('group', { name: 'Chart units' }).parentElement!).getByRole<HTMLButtonElement>('button', { name: 'Whole portfolio' })

describe('dynamics by asset class on the dashboard', () => {
  it('shows the stacked chart without the old caption', async () => {
    await renderAmountDashboard()
    expect(screen.getByRole('img', { name: FULL })).toBeTruthy()
    expect(screen.queryByText(/Weeks from the spreadsheet show receivables/)).toBeNull()
  })

  it('isolates a class from the legend and goes back on a second click', async () => {
    await renderAmountDashboard()
    const legend = within(screen.getByRole('list', { name: 'Asset classes' }))
    fireEvent.click(legend.getByRole('button', { name: 'Bank accounts' }))
    expect(screen.getByRole('img', { name: 'Bank accounts over time' })).toBeTruthy()
    expect(legend.getByRole('button', { name: 'Bank accounts' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(legend.getByRole('button', { name: 'Bank accounts' }))
    expect(screen.getByRole('img', { name: FULL })).toBeTruthy()
  })

  it('isolates from the By asset class breakdown too, and the legend follows', async () => {
    await renderAmountDashboard()
    const rows = await screen.findAllByRole('button', { name: /Shares/ })
    const row = rows.find((b) => b.closest('li') && !b.closest('ul[aria-label]'))!
    fireEvent.click(row)
    expect(screen.getByRole('img', { name: 'Shares over time' })).toBeTruthy()
    expect(within(screen.getByRole('list', { name: 'Asset classes' })).getByRole('button', { name: 'Shares' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(row)
    expect(screen.getByRole('img', { name: FULL })).toBeTruthy()
  })

  it('offers liabilities in the legend even though the breakdown leaves them out', async () => {
    await renderAmountDashboard()
    fireEvent.click(within(screen.getByRole('list', { name: 'Asset classes' })).getByRole('button', { name: 'Liabilities' }))
    expect(screen.getByRole('img', { name: 'Liabilities over time' })).toBeTruthy()
  })

  it('starts in percent: 100% stack of assets, share line when isolated', async () => {
    renderDashboard()
    await screen.findByRole('img', { name: PERCENT })
    const group = within(screen.getByRole('group', { name: 'Chart units' }))
    expect(group.getByRole('button', { name: 'Show as percent of assets' }).getAttribute('aria-pressed')).toBe('true')
    expect(group.getByRole('button', { name: 'Show in rubles' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByRole('img', { name: 'Share of total assets by asset class over time' })).toBeTruthy()
    expect(screen.queryByText(/each class as a share of total assets/)).toBeNull()
    const legend = within(screen.getByRole('list', { name: 'Asset classes' }))
    expect(legend.queryByRole('button', { name: 'Liabilities' })).toBeNull()
    fireEvent.click(legend.getByRole('button', { name: 'Bank accounts' }))
    expect(screen.getByRole('img', { name: 'Bank accounts share of assets over time' })).toBeTruthy()
    fireEvent.click(group.getByRole('button', { name: 'Show in rubles' }))
    expect(screen.getByRole('img', { name: 'Bank accounts over time' })).toBeTruthy()
  })

  it('leaves the isolated liabilities view in Dynamics when switching to percent, without resetting the rest of the page', async () => {
    await renderAmountDashboard()
    fireEvent.click(within(screen.getByRole('list', { name: 'Asset classes' })).getByRole('button', { name: 'Liabilities' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show as percent of assets' }))
    expect(screen.getByRole('img', { name: PERCENT })).toBeTruthy()
    // The page's isolated state is untouched: the breakdown row and the Whole portfolio button are still there.
    expect(wholePortfolio().disabled).toBe(false)
  })

  it('keeps Whole portfolio visible but disabled until a class is isolated, and it clears the isolation everywhere', async () => {
    await renderAmountDashboard()
    expect(wholePortfolio().disabled).toBe(true)
    expect(wholePortfolio().getAttribute('aria-disabled')).toBe('true')
    const rows = await screen.findAllByRole('button', { name: /Shares/ })
    const row = rows.find((b) => b.closest('li') && !b.closest('ul[aria-label]'))!
    fireEvent.click(row)
    expect(screen.getByRole('img', { name: 'Shares over time' })).toBeTruthy()
    expect(row.getAttribute('aria-pressed')).toBe('true')
    expect(wholePortfolio().disabled).toBe(false)
    fireEvent.click(wholePortfolio())
    expect(screen.getByRole('img', { name: FULL })).toBeTruthy()
    expect(row.getAttribute('aria-pressed')).toBe('false')
    expect(wholePortfolio().disabled).toBe(true)
  })
})
