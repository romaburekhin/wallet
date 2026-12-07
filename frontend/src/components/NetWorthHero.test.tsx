import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { NetWorthHero } from '@/components/NetWorthHero'

afterEach(cleanup)

describe('NetWorthHero invest share', () => {
  it('shows the share under the total and a pp change per row, a dash for a row that has a money baseline but no share change', () => {
    render(
      <NetWorthHero
        label="Invest portfolio"
        deltaLabel="Invest change"
        netWorth="1000000"
        latestDate="2026-11-14"
        share="39.8123"
        deltas={[
          { label: 'Week', previous: '900000', date: '2026-11-07', shareChange: '0.4' },
          { label: 'Month', previous: '800000', date: '2026-10-14', shareChange: '-1.2' },
          { label: 'YTD', previous: '700000', date: '2025-12-26' },
        ]}
      />,
    )
    expect(screen.getByText('39.8% of net worth')).toBeTruthy()
    const row = (name: RegExp) => within(screen.getByRole('table', { name: 'Invest change' })).getByRole('row', { name })
    expect(row(/Week/).lastElementChild!.textContent).toBe('+0.4 pp')
    expect(row(/Month/).lastElementChild!.textContent).toBe('-1.2 pp')
    // YTD has a money baseline ("since Dec 26, 2025") but no share there.
    expect(row(/YTD/).textContent).toContain('since')
    expect(row(/YTD/).lastElementChild!.textContent).toBe('—')
  })

  it('shows nothing about the share without one (net worth <= 0 or all-portfolio mode)', () => {
    render(<NetWorthHero netWorth="1000000" latestDate="2026-11-14" deltas={[{ label: 'Week', previous: '900000', date: '2026-11-07' }]} />)
    expect(screen.queryByText(/of net worth/)).toBeNull()
    expect(screen.queryByText(/ pp/)).toBeNull()
  })
})
