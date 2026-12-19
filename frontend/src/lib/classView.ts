import { useState } from 'react'
import { PERIOD_KEYS, type PeriodKey } from '@/lib/classPeriods'

/** Table or waterfall chart on the "Changes by asset class" cards. */
export type ClassView = 'table' | 'chart'
export const CLASS_VIEWS: readonly ClassView[] = ['table', 'chart']

const viewKey = (id: string) => `wallet.dashboard.classView.${id}`
const periodKey = (id: string) => `wallet.dashboard.classPeriod.${id}`

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null // storage blocked: the default
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* storage blocked or full: the choice just is not remembered */
  }
}

/** The card's remembered view; the chart when nothing valid is stored. */
export function loadClassView(id: string): ClassView {
  return CLASS_VIEWS.find((v) => v === read(viewKey(id))) ?? 'chart'
}

export function saveClassView(id: string, view: ClassView): void {
  write(viewKey(id), view)
}

/** The card's remembered chart period; Week when nothing valid is stored. */
export function loadClassPeriod(id: string): PeriodKey {
  return PERIOD_KEYS.find((k) => k === read(periodKey(id))) ?? 'week'
}

export function saveClassPeriod(id: string, period: PeriodKey): void {
  write(periodKey(id), period)
}

/** The card's view and chart period, remembered per card id. */
export function useClassView(id: string) {
  const [view, setView] = useState(() => loadClassView(id))
  const [period, setPeriod] = useState(() => loadClassPeriod(id))
  return {
    view,
    period,
    setView: (v: ClassView) => {
      setView(v)
      saveClassView(id, v)
    },
    setPeriod: (p: PeriodKey) => {
      setPeriod(p)
      saveClassPeriod(id, p)
    },
  }
}
