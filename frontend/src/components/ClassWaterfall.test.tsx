import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { PeriodCell, PeriodRow } from '@/lib/classPeriods'
import { waterfall } from '@/lib/classWaterfall'
import { formatMoney } from '@/lib/money'
import { ClassWaterfall } from './ClassWaterfall'

afterEach(cleanup)

const v = (delta: string, percent?: string): PeriodCell => ({ kind: 'value', delta, percent })
const none: PeriodCell = { kind: 'none' }
const row = (key: string, label: string, value: string, week: PeriodCell, extra: Partial<PeriodRow> = {}): PeriodRow => ({
  key,
  label,
  value,
  cells: { week, month: none, m3: none, m6: none, ytd: none },
  ...extra,
})
const total = (value: string, week: PeriodCell) => row('net', 'Net worth', value, week, { isTotal: true })

function show(rows: PeriodRow[]) {
  render(<ClassWaterfall data={waterfall(rows, 'week')} period="week" ccy="RUB" startDate="2026-11-09" endDate="2026-11-16" />)
  return within(screen.getByRole('list', { name: 'Change by asset class, Week' })).getAllByRole('listitem')
}
const money = (x: string) => formatMoney(x, 'RUB', { digits: 0, signed: true })
const netRow = (items: HTMLElement[]) => items.at(-1)!
const bar = (li: HTMLElement) => li.querySelector<HTMLElement>('[data-bar]')!
const anchor = (li: HTMLElement, text: string) => within(li).getByText(text).getAttribute('data-anchor')

describe('ClassWaterfall end labels', () => {
  it('anchors the start date and Today away from each other when the net change is small', () => {
    const net = netRow(show([row('share', 'Shares', '500000', v('100000')), row('liability', 'Liabilities', '-95000', v('-95000')), total('405000', v('5000', '1.2'))]))
    const [start, today] = [anchor(net, 'Nov 9'), anchor(net, 'Today')]
    expect(start).not.toBe(today)
    expect(start).toBe('-translate-x-full')
    expect(today).toBe('translate-x-0')
  })

  it('does the same in the middle of the chart', () => {
    // The range runs from -60000 to +100000: the start sits at about 37%, the end 1% further.
    const net = netRow(show([row('share', 'Shares', '1', v('100000')), row('bond', 'Bonds', '1', v('-160000')), row('cash', 'Cash', '1', v('62000')), total('1', v('2000'))]))
    expect(anchor(net, 'Nov 9')).not.toBe(anchor(net, 'Today'))
  })

  it('puts the labels the other way round when the change is negative and small', () => {
    const net = netRow(show([row('share', 'Shares', '1', v('100000')), row('liability', 'Liabilities', '1', v('-105000')), total('1', v('-5000'))]))
    expect(anchor(net, 'Today')).toBe('-translate-x-full')
    expect(anchor(net, 'Nov 9')).toBe('translate-x-0')
  })

  it('keeps each centred on its point, or against the edge, when they are far apart', () => {
    const net = netRow(show([row('share', 'Shares', '1', v('100000')), total('1', v('100000'))]))
    expect(anchor(net, 'Nov 9')).toBe('translate-x-0') // at the left edge
    expect(anchor(net, 'Today')).toBe('-translate-x-full') // at the right edge
  })
})

describe('ClassWaterfall style', () => {
  it('draws a bar with a left and a width from the running total, and never past the right edge', () => {
    const items = show([row('share', 'Shares', '1', v('100000')), row('bond', 'Bonds', '1', v('-25000')), total('1', v('75000'))])
    expect(bar(items[0]).style.left).toContain('100% - 3px')
    expect(bar(items[0]).style.left).toContain('0%')
    expect(bar(items[0]).style.width).toContain('100%')
    // The loss runs from 100% back to 75%: it starts at 75% of the column and is 25% wide.
    expect(bar(items[1]).style.left).toContain('75%')
    expect(bar(items[1]).style.width).toContain('25%')
  })

  it('colours a negative net change and its pill coral', () => {
    const items = show([row('bond', 'Bonds', '1', v('-30000')), total('1', v('-30000', '-4.5'))])
    const net = netRow(items)
    expect(bar(net).style.background).toBe('var(--heat-negative)')
    expect(within(net).getByText(money('-30000')).className).toContain('text-negative')
    const pill = screen.getByText('-4.5%').parentElement!
    expect(pill.className).toContain('bg-negative-bg')
    expect(pill.textContent).toContain(money('-30000'))
  })

  it('shows the signed amount and the percent in the change pill', () => {
    show([row('bond', 'Bonds', '1', v('30000')), total('1', v('30000', '4.5'))])
    const pill = screen.getByText('+4.5%').parentElement!
    expect(pill.className).toContain('bg-positive-bg')
    expect(pill.textContent).toBe(`${money('30000')}+4.5%`)
  })

  it('draws a net change that rounds to zero neutral, without crashing', () => {
    const items = show([row('bond', 'Bonds', '1', v('0.2')), total('1000', v('0.2', '0.0'))])
    expect(items).toHaveLength(1) // only the net change row: no steps
    const net = netRow(items)
    expect(bar(net).style.background).toContain('var(--muted-foreground)')
    expect(within(net).getByText(money('0.2')).className).toContain('text-muted-foreground')
    const pill = screen.getByText(money('0.2'), { selector: 'span.rounded-full' })
    expect(pill.className).toContain('text-muted-foreground')
    expect(pill.className).not.toContain('positive')
    expect(within(net).getByText('Today')).toBeTruthy()
  })

  it('draws an exactly zero net change neutral too', () => {
    const net = netRow(show([row('bond', 'Bonds', '1', v('0')), total('1000', v('0', undefined))]))
    expect(bar(net).style.background).toContain('var(--muted-foreground)')
  })
})
