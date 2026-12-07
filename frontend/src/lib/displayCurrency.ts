import { useState } from 'react'
import type { components } from '@/api/schema'
import { divideDecimal } from '@/lib/money'

type FxPoint = components['schemas']['FxRatePoint']

export const DISPLAY_CURRENCIES = ['RUB', 'USD', 'EUR'] as const
export type DisplayCcy = (typeof DISPLAY_CURRENCIES)[number]

const STORAGE_KEY = 'wallet.displayCurrency'

export function loadDisplayCcy(): DisplayCcy {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY)
    return DISPLAY_CURRENCIES.find((c) => c === v) ?? 'RUB'
  } catch {
    return 'RUB' // storage blocked or unavailable
  }
}

export function saveDisplayCcy(ccy: DisplayCcy): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, ccy)
  } catch {
    // The choice just is not remembered.
  }
}

/** The remembered display currency (RUB by default). */
export function useDisplayCurrency(): [DisplayCcy, (c: DisplayCcy) => void] {
  const [ccy, setCcy] = useState<DisplayCcy>(() => loadDisplayCcy())
  return [
    ccy,
    (next) => {
      saveDisplayCcy(next)
      setCcy(next)
    },
  ]
}

export interface WeekRate {
  rate: string
  /** The date the rate belongs to; differs from the week's date when a neighbouring date's rate was used. */
  rateDate: string
  approximate: boolean
}

/** Series points by snapshot date. Joined by `date`, never by position: the series includes drafts, other lists do not. */
export function rateByDate(series: readonly FxPoint[]): Map<string, WeekRate> {
  return new Map(series.map((p) => [p.date, { rate: p.rate_to_base, rateDate: p.rate_date, approximate: p.rate_date !== p.date }]))
}

/** value_in_ccy = value_base / rate for that week's own date, exact, rounded half up to 2 places. */
export function convertAt(valueBase: string, week: WeekRate): string {
  return divideDecimal(valueBase, week.rate, 2)
}

/** Conversion is possible only when every date that is shown has a rate (an empty series never qualifies). */
export function coversDates(rates: ReadonlyMap<string, WeekRate>, dates: readonly string[]): boolean {
  return dates.length > 0 && dates.every((d) => rates.has(d))
}
