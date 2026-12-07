import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { metricOf } from '@/lib/plan'
import { PlanChartCard, PlanLegend } from './PlanChart'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const chart = () => screen.getByRole('img', { name: /^Planned and actual/ })

describe('PlanChartCard', () => {
  it('is one card titled "Plan and actual portfolio" that opens on Portfolio with bars', async () => {
    render(<PlanChartCard rows={(await mockApi.planVsActual(2026)).months} />)
    expect(screen.getByText('Plan and actual portfolio')).toBeTruthy()
    const tabs = within(screen.getByRole('tablist', { name: 'Chart metric' })).getAllByRole('tab')
    expect(tabs.map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
      ['Portfolio', 'true'],
      ['Interest', 'false'],
    ])
    const view = within(screen.getByRole('group', { name: 'Chart type' })).getAllByRole('button')
    expect(view.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['Bars', 'true'],
      ['Lines', 'false'],
    ])
    expect(chart().getAttribute('data-metric')).toBe('portfolio')
    expect(chart().getAttribute('data-view')).toBe('bars')
    expect(screen.getByRole('tabpanel').contains(chart())).toBe(true)
  })

  it('switches the metric with the tabs (also with the arrow keys) and the drawing with the toggle, independently', async () => {
    render(<PlanChartCard rows={(await mockApi.planVsActual(2026)).months} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Interest' }))
    expect(chart().getAttribute('data-metric')).toBe('interest')
    expect(chart().getAttribute('data-view')).toBe('bars')
    fireEvent.click(screen.getByRole('button', { name: 'Lines' }))
    expect(chart().getAttribute('data-view')).toBe('lines')
    expect(chart().getAttribute('data-metric')).toBe('interest')
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' })
    expect(chart().getAttribute('data-metric')).toBe('portfolio')
    expect(screen.getByRole('tab', { name: 'Portfolio' }).getAttribute('aria-selected')).toBe('true')
    expect(chart().getAttribute('data-view')).toBe('lines')
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' })
    expect(screen.getByRole('tab', { name: 'Interest' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'Home' })
    expect(screen.getByRole('tab', { name: 'Portfolio' }).getAttribute('aria-selected')).toBe('true')
  })

  it('has a legend with Plan and Actual', async () => {
    render(<PlanLegend view="bars" />)
    expect(screen.getByRole('list', { name: 'Chart legend' }).textContent).toBe('PlanActual')
  })
})

describe('metricOf', () => {
  it('compares plan end with the portfolio fact, and plan interest with the interest fact', async () => {
    const mar = (await mockApi.planVsActual(2026)).months[2]
    expect(metricOf(mar, 'portfolio')).toEqual({ plan: mar.plan_end, actual: mar.portfolio_fact, diff: mar.portfolio_diff })
    expect(metricOf(mar, 'interest')).toEqual({ plan: mar.plan_interest, actual: mar.interest_fact, diff: mar.interest_diff })
  })

  it('has no actual and no difference for a month without a fact', async () => {
    const dec = (await mockApi.planVsActual(2026)).months[11]
    expect(metricOf(dec, 'portfolio')).toMatchObject({ actual: null, diff: null })
    expect(metricOf(dec, 'interest')).toMatchObject({ actual: null, diff: null })
  })
})
