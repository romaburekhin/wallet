import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { components } from '@/api/schema'
import { BreakdownBars } from '@/components/BreakdownBars'
import { NetWorthHero } from '@/components/NetWorthHero'
import { MemoryRouter } from 'react-router-dom'
import { DashboardPage } from './DashboardPage'

type Summary = components['schemas']['SnapshotSummary']

const state = vi.hoisted(() => ({ list: [] as unknown[] }))

vi.mock('@/api/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hooks')>()),
  useSnapshots: () => ({ isPending: false, isError: false, data: state.list }),
  useSnapshot: () => ({ isPending: true, isError: false, data: undefined }),
}))

afterEach(cleanup)

function summary(id: number, status: Summary['status'], net: string): Summary {
  return {
    id,
    date: `2026-11-${String(id).padStart(2, '0')}`,
    status,
    source: 'app',
    note: null,
    totals: { assets_base: net, liabilities_base: '0.0000', net_worth_base: net },
  }
}

describe('DashboardPage', () => {
  it('shows an empty state instead of crashing on an empty snapshot list', () => {
    state.list = []
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(screen.getByText(/No finalized weeks yet/)).toBeTruthy()
  })

  it('shows the empty state when only drafts exist', () => {
    state.list = [summary(2, 'draft', '100.0000')]
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    expect(screen.getByText(/No finalized weeks yet/)).toBeTruthy()
  })
})

describe('NetWorthHero', () => {
  const D = '2026-11-16'

  it('lays the deltas out as a compact grid: label, amount, percent, baseline date', () => {
    render(
      <NetWorthHero
        netWorth="1500000.0000"
        latestDate={D}
        deltas={[
          { label: 'Week', previous: '1400000.0000', date: '2026-11-09' },
          { label: 'Month', previous: '1200000.0000', date: '2026-10-16' },
          { label: 'YTD', previous: '1000000.0000', date: '2025-12-26' },
        ]}
      />,
    )
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Week', 'Month', 'YTD'])
    expect(screen.getByText('since Nov 9')).toBeTruthy()
    expect(screen.getByText('since Dec 26, 2025')).toBeTruthy() // another year than the latest snapshot
    expect(screen.queryByText(/includes liabilities/)).toBeNull()
  })

  it('hides the percent when the previous value is zero', () => {
    render(<NetWorthHero netWorth="500.0000" latestDate={D} deltas={[{ label: 'Week', previous: '0.0000', date: '2026-11-09' }]} />)
    expect(screen.queryByText(/%/)).toBeNull()
  })

  it('divides by |previous| so a gain from a negative base stays positive', () => {
    render(<NetWorthHero netWorth="-50.0000" latestDate={D} deltas={[{ label: 'Week', previous: '-100.0000', date: '2026-11-09' }]} />)
    expect(screen.getByText(/\+50\.0%/)).toBeTruthy()
  })

  it('treats a sub-ruble move as flat', () => {
    render(<NetWorthHero netWorth="1000.4000" latestDate={D} deltas={[{ label: 'Week', previous: '1000.0000', date: '2026-11-09' }]} />)
    expect(screen.getByText(/No change/)).toBeTruthy()
  })
})

describe('BreakdownBars', () => {
  it('uses the sum of positive buckets as the denominator and shows no percent for negative ones', () => {
    render(
      <BreakdownBars
        items={[
          { key: 'a', label: 'A', value: '300.0000', color: 'red' },
          { key: 'b', label: 'B', value: '100.0000', color: 'blue' },
          { key: 'c', label: 'C', value: '-50.0000', color: 'green' },
        ]}
      />,
    )
    expect(screen.getByText('(75.0%)')).toBeTruthy()
    expect(screen.getByText('(25.0%)')).toBeTruthy()
    expect(screen.getAllByText(/%/)).toHaveLength(2)
  })
})
