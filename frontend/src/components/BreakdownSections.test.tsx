import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { BreakdownSections, type BreakdownItem } from './BreakdownBars'

afterEach(cleanup)

const row = (key: string, value: string, extra: Partial<BreakdownItem> = {}): BreakdownItem => ({ key, label: key, value, color: 'red', ...extra })

describe('BreakdownSections', () => {
  const assets = [row('A', '600'), row('B', '300'), row('C', '100'), row('D', '-50', { overdrawn: true })]

  it('shows percents of the positive asset rows that add up to 100, and none for the overdrawn row', () => {
    render(<BreakdownSections assets={assets} liabilities={[]} netWorth="950" />)
    const pcts = screen.getAllByText(/^\(\d+\.\d%\)$/).map((e) => Number(e.textContent!.replace(/[()%]/g, '')))
    expect(pcts).toEqual([60, 30, 10])
    expect(pcts.reduce((a, b) => a + b, 0)).toBe(100)
    expect(screen.getByText('overdrawn')).toBeTruthy()
  })

  it('shows liabilities in red without a percent, then the net worth row', () => {
    render(<BreakdownSections assets={assets} liabilities={[row('Liabilities', '-200')]} netWorth="750" />)
    const li = screen.getByText('Liabilities', { selector: 'li span' }).closest('li')!
    expect(li.textContent).toContain('-₽200')
    expect(li.textContent).not.toContain('%')
    expect(li.querySelector('.text-negative')).toBeTruthy()
    expect(screen.getByText('Net worth').nextElementSibling!.textContent).toBe('₽750')
  })

  it('leaves the liabilities section out when there are none', () => {
    const { container } = render(<BreakdownSections assets={assets} liabilities={[]} netWorth="950" />)
    expect(container.querySelectorAll('hr')).toHaveLength(1) // only the one above Net worth
    expect(screen.queryByText('Liabilities')).toBeNull()
  })

  it('labels the liabilities section', () => {
    render(<BreakdownSections assets={assets} liabilities={[row('RUB', '-200')]} netWorth="750" />)
    expect(screen.getByText('Liabilities')).toBeTruthy()
  })

  it('shows the native amount note in the inline (currency) rows', () => {
    render(<BreakdownSections assets={[row('USD', '900', { note: '$10,000' }), row('RUB', '100')]} liabilities={[]} netWorth="1000" inline />)
    expect(screen.getByText('$10,000')).toBeTruthy()
  })

  it('shows the overdrawn tag in the inline rows', () => {
    render(<BreakdownSections assets={[row('RUB', '100'), row('EUR', '-50', { overdrawn: true })]} liabilities={[]} netWorth="50" inline />)
    expect(screen.getByText('overdrawn')).toBeTruthy()
  })

  it('reads a tiny positive share as <0.1% and colours only negative rows red', () => {
    const { container } = render(<BreakdownSections assets={[row('Big', '1000000'), row('Tiny', '1'), row('Zero', '0')]} liabilities={[]} netWorth="1000001" />)
    expect(screen.getByText('(<0.1%)')).toBeTruthy()
    expect(container.querySelectorAll('.text-negative')).toHaveLength(0)
  })
})
