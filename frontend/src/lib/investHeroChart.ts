import { useState } from 'react'

/** Which chart the Invest hero shows: the portfolio value, or its share of net worth. */
export const HERO_CHARTS = ['value', 'share'] as const
export type HeroChart = (typeof HERO_CHARTS)[number]

export const HERO_CHART_LABEL: Record<HeroChart, string> = { value: 'Invest portfolio', share: 'Share of net worth' }

export const HERO_CHART_ARIA: Record<HeroChart, string> = { value: 'Invest portfolio value chart', share: 'Share of net worth chart' }

const STORAGE_KEY = 'wallet.investHeroChart'

export function loadHeroChart(): HeroChart {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY)
    return HERO_CHARTS.find((c) => c === v) ?? 'value'
  } catch {
    return 'value' // storage blocked or unavailable
  }
}

export function saveHeroChart(chart: HeroChart): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, chart)
  } catch {
    // The choice just is not remembered.
  }
}

/** The remembered hero chart (the portfolio value by default). */
export function useInvestHeroChart(): [HeroChart, (c: HeroChart) => void] {
  const [chart, setChart] = useState<HeroChart>(() => loadHeroChart())
  return [
    chart,
    (next) => {
      saveHeroChart(next)
      setChart(next)
    },
  ]
}
