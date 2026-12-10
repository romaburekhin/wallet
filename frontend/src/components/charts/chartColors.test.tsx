import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ACTUAL_COLOR } from '@/lib/chartColors'
import { NetWorthChart } from './charts'

afterEach(cleanup)

describe('the Actual colour', () => {
  it('is the green token of the Actual series of the Plan chart, and not the old orange one', () => {
    expect(ACTUAL_COLOR).toBe('var(--chart-3)')
    expect(ACTUAL_COLOR).not.toBe('var(--chart-2)')
  })

  it('has the Plan chart take its Actual colour from the same module', () => {
    const source = readFileSync('src/components/charts/PlanChart.tsx', 'utf8')
    expect(source).toContain("import { ACTUAL_COLOR, PLAN_COLOR } from '@/lib/chartColors'")
    expect(source).not.toMatch(/const ACTUAL_COLOR\s*=/)
  })

  it('draws the hero legend swatch of the invest portfolio as a dashed muted line, like the line itself', () => {
    render(<NetWorthChart data={[{ date: '2026-03-01', value: 9, invest: 4 }]} />)
    const swatch = screen.getByText('Invest portfolio').querySelector('span')!
    expect(swatch.getAttribute('style')).toContain('var(--muted-foreground)')
    expect(swatch.className).toContain('border-dashed')
  })

  it('is a green in every theme: the token is defined in the light, dark and Classic blocks', () => {
    const css = readFileSync('src/index.css', 'utf8')
    expect(css.match(/--chart-3:\s*#[0-9a-f]{6}/gi)).toHaveLength(3)
  })
})
