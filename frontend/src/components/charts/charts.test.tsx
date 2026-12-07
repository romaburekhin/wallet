import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { sortTipItems } from '@/lib/history'
import { ChartTooltip, NetWorthChart } from './charts'

afterEach(cleanup)

// Payload in stack order (the order the legend and the colours use), not in value order.
const PAYLOAD = [
  { name: 'Bonds', value: 10 },
  { name: 'Liabilities', value: -5 },
  { name: 'Zero', value: 0 },
  { name: 'Shares', value: 30 },
  { name: 'Cash', value: 20 },
]

describe('chart tooltip order', () => {
  it('sorts rows from the largest to the smallest value, a negative last, and drops zeros', () => {
    expect(sortTipItems(PAYLOAD).map((p) => p.name)).toEqual(['Shares', 'Cash', 'Bonds', 'Liabilities'])
  })

  it('does not reorder the payload it was given', () => {
    const before = PAYLOAD.map((p) => p.name)
    sortTipItems(PAYLOAD)
    expect(PAYLOAD.map((p) => p.name)).toEqual(before)
  })

  it('renders the rows in value order', () => {
    render(<ChartTooltip active label="2026-11-16" payload={PAYLOAD} format={(v) => String(v)} />)
    const names = screen.getAllByText(/^(Bonds|Liabilities|Shares|Cash)$/).map((e) => e.textContent)
    expect(names).toEqual(['Shares', 'Cash', 'Bonds', 'Liabilities'])
  })
})

describe('hero chart legend and tooltip', () => {
  it('names both series when the invest portfolio is present, and the tooltip lists both values', () => {
    render(<NetWorthChart data={[{ date: '2026-03-01', value: 9, invest: 4 }, { date: '2026-03-08', value: 10, invest: null }]} />)
    expect(screen.getByRole('list', { name: 'Chart legend' }).textContent).toBe('Net worthInvest portfolio')
    cleanup()
    render(<ChartTooltip active label="2026-03-01" payload={[{ name: 'Net worth', value: 9 }, { name: 'Invest portfolio', value: 4 }]} format={(v) => String(v)} />)
    expect(screen.getByText('Net worth')).toBeTruthy()
    expect(screen.getByText('Invest portfolio')).toBeTruthy()
  })

  it('has no legend without an invest series, and a tooltip skips a series with no value on that date', () => {
    render(<NetWorthChart data={[{ date: '2026-03-01', value: 9 }]} />)
    expect(screen.queryByRole('list', { name: 'Chart legend' })).toBeNull()
    cleanup()
    render(<ChartTooltip active label="2026-03-01" payload={[{ name: 'Net worth', value: null as unknown as number }, { name: 'Invest portfolio', value: 4 }]} format={(v) => String(v)} />)
    expect(screen.queryByText('Net worth')).toBeNull()
    expect(screen.getByText('Invest portfolio')).toBeTruthy()
  })
})
