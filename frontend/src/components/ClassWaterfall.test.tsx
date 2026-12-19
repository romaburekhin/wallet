import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

describe('ClassWaterfall drill-down', () => {
  const asset = (key: string, label: string, week: PeriodCell, title?: string) => row(key, label, '1', week, title ? { title } : {})
  // Made-up positions: Shares gained 100000 (Search Corp 70000, Mid Cap 40000, Oil Co -10000).
  const rows = () => [
    row('share', 'Shares', '1', v('100000'), { children: [asset('sc', 'Search Corp', v('70000'), 'Search Corp Inc (SRCH)'), asset('oc', 'Oil Co', v('-10000')), asset('mc', 'Mid Cap', v('40000'))] }),
    row('bond', 'Bonds', '1', v('-40000'), { children: [asset('lb', 'Large Bank', v('-40000'))] }),
    row('cash', 'Cash', '1', v('5000')),
    total('1', v('65000')),
  ]
  const button = (name: string) => screen.getByRole('button', { name: new RegExp(name) })

  it('shows the assets under a class on click and hides them on a second click', () => {
    show(rows())
    expect(screen.queryByText('Search Corp')).toBeNull()
    fireEvent.click(button('Shares'))
    const items = within(screen.getByRole('list', { name: 'Change by asset class, Week' })).getAllByRole('listitem')
    // Shares, then its three assets right under it (gains first), then the next class.
    expect(items[0].textContent).toContain('Shares')
    expect(items[1].textContent).toContain('Search Corp')
    expect(items[1].textContent).toContain(money('70000'))
    expect(items[2].textContent).toContain('Mid Cap')
    expect(items[3].textContent).toContain('Oil Co')
    expect(items[4].textContent).toContain('Cash')
    fireEvent.click(button('Shares'))
    expect(screen.queryByText('Search Corp')).toBeNull()
  })

  it('toggles aria-expanded and points aria-controls at the asset rows', () => {
    show(rows())
    expect(button('Shares').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button('Shares'))
    expect(button('Shares').getAttribute('aria-expanded')).toBe('true')
    const id = button('Shares').getAttribute('aria-controls')!
    const list = document.getElementById(id)!
    expect(list.tagName).toBe('UL')
    expect(list.getAttribute('aria-label')).toBe('Shares assets')
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('list', { name: 'Shares assets' })).toBe(list)
    fireEvent.click(button('Shares'))
    expect(button('Shares').getAttribute('aria-expanded')).toBe('false')
  })

  it('lets several classes be open at once', () => {
    show(rows())
    fireEvent.click(button('Shares'))
    fireEvent.click(button('Bonds'))
    expect(screen.getByText('Search Corp')).toBeTruthy()
    expect(screen.getByText('Large Bank')).toBeTruthy()
    expect(button('Shares').getAttribute('aria-expanded')).toBe('true')
    expect(button('Bonds').getAttribute('aria-expanded')).toBe('true')
  })

  it('makes only classes with assets buttons', () => {
    show([...rows().slice(0, 3), row('receivable', 'Receivables', '1', none), total('1', v('70000'))])
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['▸Shares', '▸Bonds'])
    expect(screen.getByText('Not comparable')).toBeTruthy()
    expect(screen.getByText('Cash').closest('button')).toBeNull()
    expect(screen.getByText('Not comparable').closest('button')).toBeNull()
  })

  it('has no buttons when no class has assets', () => {
    show([row('share', 'Shares', '1', v('100000')), total('1', v('100000'))])
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('draws asset rows smaller, indented, with the same bar shape, a pale fill with a sign-coloured edge, and a tooltip', () => {
    show(rows())
    fireEvent.click(button('Shares'))
    fireEvent.click(button('Bonds'))
    const gain = screen.getByText('Search Corp')
    expect(gain.className).toContain('pl-5')
    expect(gain.getAttribute('title')).toBe('Search Corp Inc (SRCH)')
    const li = gain.closest('li')!
    expect(li.className).toContain('h-8')
    expect(li.className).toContain('text-sm')
    expect(bar(li).className).toContain('h-3.5')
    expect(bar(li).className).toContain('rounded-[3px]')
    expect(bar(li).style.width).toContain('max(3px')
    // Paler than a class bar (55%), with an edge, so assets do not blend into their class.
    expect(bar(li).style.background).toContain('var(--heat-positive) 18%')
    expect(bar(li).style.boxShadow).toContain('var(--heat-positive) 80%')
    expect(bar(li).closest('[aria-hidden]')).not.toBeNull()
    expect(within(li).getByText(money('70000')).className).toContain('text-positive')
    const loss = screen.getByText('Large Bank').closest('li')!
    expect(bar(loss).style.background).toContain('var(--heat-negative) 18%')
    expect(bar(loss).style.boxShadow).toContain('var(--heat-negative) 80%')
    expect(within(loss).getByText(money('-40000')).className).toContain('text-negative')
    // The faint start line runs through asset rows too.
    expect(li.querySelector('.bg-border')).not.toBeNull()
  })

  // A rebalance inside one class: 1100000 bought, 1000000 sold, 100000 net.
  const rebalance = () => [
    row('fund', 'Funds', '1', v('100000'), { children: [asset('a', 'Growth Fund', v('1100000')), asset('b', 'Value Fund', v('-1000000'))] }),
    total('1', v('100000')),
  ]
  const width = (li: HTMLElement) => bar(li).style.width

  it('ignores the assets of closed classes in the scale, and widens it when the class opens', () => {
    show(rebalance())
    const list = () => within(screen.getByRole('list', { name: 'Change by asset class, Week' }))
    // Collapsed: the class bar fills the column although its assets are ten times bigger.
    expect(width(list().getAllByRole('listitem')[0])).toContain('100%')
    fireEvent.click(button('Funds'))
    // Open: the scale now reaches 1100000, so the class bar is a tenth of it.
    expect(width(list().getAllByRole('listitem')[0])).toContain('9.09')
    fireEvent.click(button('Funds'))
    expect(width(list().getAllByRole('listitem')[0])).toContain('100%')
  })

  it('widens the scale only for the class that is open', () => {
    show([...rebalance().slice(0, 1), row('bond', 'Bonds', '1', v('50000'), { children: [asset('c', 'Large Bank', v('50000'))] }), total('1', v('150000'))])
    fireEvent.click(button('Bonds'))
    // Bonds starts at 100000 and has one asset of 50000: the scale is still 0..150000, Funds' assets stay out of it.
    const items = within(screen.getByRole('list', { name: 'Change by asset class, Week' })).getAllByRole('listitem')
    expect(width(items[0])).toContain('66.66')
  })

  it('includes the peak of a class that is negative overall when it is open', () => {
    show([row('bond', 'Bonds', '1', v('300')), row('share', 'Shares', '1', v('-100'), { children: [asset('a', 'Oil Co', v('-150')), asset('b', 'Large Bank', v('50'))] }), total('1', v('200'))])
    const items = () => within(screen.getByRole('list', { name: 'Change by asset class, Week' })).getAllByRole('listitem')
    expect(width(items()[0])).toContain('100%')
    fireEvent.click(button('Shares'))
    // The assets rise to 350 (300 + 50) before falling to 200: the scale is 0..350.
    expect(width(items()[0])).toContain('85.71')
    expect(width(items()[1])).toContain('28.57') // Shares itself: 100 of 350
    expect(width(items()[2])).toContain('14.28') // its first asset, +50 of 350
  })

  it('opens classes independently, with a distinct list for each', () => {
    show(rows())
    fireEvent.click(button('Shares'))
    fireEvent.click(button('Bonds'))
    const ids = [button('Shares'), button('Bonds')].map((b) => b.getAttribute('aria-controls')!)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) expect(document.getElementById(id)).not.toBeNull()
    expect(screen.getByRole('list', { name: 'Shares assets' })).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Bonds assets' })).toBeTruthy()
  })

  it('keeps a class open when the period changes', () => {
    const withMonth = (rs: PeriodRow[]) => rs.map((r): PeriodRow => ({ ...r, cells: { ...r.cells, month: r.cells.week }, children: r.children?.map((c) => ({ ...c, cells: { ...c.cells, month: c.cells.week } })) }))
    const props = { ccy: 'RUB', startDate: '2026-11-09', endDate: '2026-11-16' }
    const data = withMonth(rows())
    const { rerender } = render(<ClassWaterfall data={waterfall(data, 'week')} period="week" {...props} />)
    fireEvent.click(button('Shares'))
    rerender(<ClassWaterfall data={waterfall(data, 'month')} period="month" {...props} />)
    expect(screen.getByRole('list', { name: 'Change by asset class, Month' })).toBeTruthy()
    expect(button('Shares').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Search Corp')).toBeTruthy()
  })

  it('truncates a long label and keeps the full text as a tooltip, for classes and assets', () => {
    show([row('share', 'A very long class name that cannot fit', '1', v('100'), { children: [asset('a', 'Corporate eurobond 2027 series B', v('100'))] }), total('1', v('100'))])
    const cls = screen.getByText('A very long class name that cannot fit')
    expect(cls.className).toContain('truncate')
    expect(cls.getAttribute('title')).toBe('A very long class name that cannot fit')
    expect(cls.parentElement!.className).toContain('min-w-0')
    fireEvent.click(button('A very long'))
    const a = screen.getByText('Corporate eurobond 2027 series B')
    expect(a.className).toContain('truncate')
    expect(a.className).toContain('min-w-0')
    expect(a.getAttribute('title')).toBe('Corporate eurobond 2027 series B')
  })

  it('keeps the scale wide enough for an asset that runs past its class', () => {
    // Search Corp +150000 then Oil Co -50000: the class ends at 100000, but its asset chain peaks at 150000.
    show([row('share', 'Shares', '1', v('100000'), { children: [asset('sc', 'Search Corp', v('150000')), asset('oc', 'Oil Co', v('-50000'))] }), total('1', v('100000'))])
    fireEvent.click(button('Shares'))
    const items = within(screen.getByRole('list', { name: 'Change by asset class, Week' })).getAllByRole('listitem')
    expect(bar(items[0]).style.width).toContain('66.66')
    expect(bar(items[1]).style.width).toContain('100%')
  })
})
