import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { UnpricedReport } from './UnpricedReport'

describe('UnpricedReport', () => {
  it('folds a reason shared by several rows into one line with a count, names and detail inside', () => {
    render(
      <UnpricedReport
        groups={[
          { reason: 'Source A is not answering', detail: 'ConnectError: handshake failed', failed: true, names: ['Alpha bond', 'Beta bond', 'Gamma share'] },
          { reason: 'no quote on or before 2026-01-09', failed: true, names: ['Delta fund'] },
        ]}
      />,
    )
    const items = within(screen.getByRole('list', { name: 'Rows without a new price' })).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    const group = items[0].querySelector('details')!
    expect(group.open).toBe(false)
    expect(group.querySelector('summary')!.textContent).toBe('Source A is not answering — 3 positions')
    fireEvent.click(group.querySelector('summary')!)
    expect(group.textContent).toContain('Alpha bond, Beta bond, Gamma share')
    expect(group.textContent).toContain('ConnectError: handshake failed')
    expect(items[1].textContent).toBe('Delta fund — no quote on or before 2026-01-09')
    expect(items[1].querySelector('details')).toBeNull()
  })

  it('capitalises a folded reason', () => {
    render(<UnpricedReport groups={[{ reason: 'no quote on or before 2026-01-09', failed: true, names: ['Alpha bond', 'Beta bond'] }]} />)
    expect(screen.getByText('No quote on or before 2026-01-09 — 2 positions')).toBeTruthy()
  })
})
