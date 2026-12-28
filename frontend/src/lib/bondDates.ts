import type { components } from '@/api/schema'
import { moscowToday } from './dates'
import { formatDate } from './money'

type Instrument = components['schemas']['InstrumentRead']

/** Every known date of a bond in words, earliest first; null when none is known. A put or call already behind says so. */
export function bondDatesText(bond: Instrument): string | null {
  const known = [
    { date: bond.put_date, label: 'Put', note: ' (you can sell it back to the issuer)' },
    { date: bond.call_date, label: 'Call', note: ' (the issuer can redeem early)' },
    { date: bond.maturity_date, label: 'Maturity', note: '' },
  ].flatMap((d) => (d.date ? [{ ...d, date: d.date }] : []))
  if (known.length === 0) return null
  // ISO dates order as plain strings.
  known.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const today = moscowToday()
  return known.map((d) => `${d.label} ${formatDate(d.date)}${d.note && (d.date < today ? ' (passed)' : d.note)}`).join(' · ')
}
