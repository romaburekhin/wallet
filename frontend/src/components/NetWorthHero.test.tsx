import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { NetWorthHero } from '@/components/NetWorthHero'

afterEach(cleanup)

describe('NetWorthHero invest share', () => {
  it('shows the share under the total and no percentage-point column', () => {
    render(
      <NetWorthHero
        label="Invest portfolio"
        deltaLabel="Invest change"
        netWorth="1000000"
        latestDate="2026-11-14"
        share="39.8123"
        deltas={[
          { label: 'Week', previous: '900000', date: '2026-11-07' },
          { label: 'Month', previous: '800000', date: '2026-10-14' },
          { label: 'YTD', previous: '700000', date: '2025-12-26' },
        ]}
      />,
    )
    expect(screen.getByText('39.8% of net worth')).toBeTruthy()
    const row = (name: RegExp) => within(screen.getByRole('table', { name: 'Invest change' })).getByRole('row', { name })
    // Each row ends with its baseline date; the share change in pp is not shown.
    expect(row(/Week/).lastElementChild!.textContent).toBe('since Nov 7')
    expect(row(/Month/).lastElementChild!.textContent).toBe('since Oct 14')
    expect(row(/YTD/).lastElementChild!.textContent).toBe('since Dec 26, 2025')
    expect(screen.queryByText(/ pp/)).toBeNull()
  })

  it('shows nothing about the share without one (net worth <= 0 or all-portfolio mode)', () => {
    render(<NetWorthHero netWorth="1000000" latestDate="2026-11-14" deltas={[{ label: 'Week', previous: '900000', date: '2026-11-07' }]} />)
    expect(screen.queryByText(/of net worth/)).toBeNull()
    expect(screen.queryByText(/ pp/)).toBeNull()
  })
})
