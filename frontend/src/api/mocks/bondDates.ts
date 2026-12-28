// The server's bond date rules, as far as the mocks need them (docs/api-contract.md, "Bond dates").
import { moscowToday } from '@/lib/dates'
import type { components } from '../schema'

type Instrument = components['schemas']['InstrumentRead']

/** The instrument as a response: the earliest date not yet passed, or a past maturity (redeemed). */
export function readInstrument(stored: Instrument, today: string = moscowToday()): Instrument {
  // In tie order: maturity, then put.
  const dates = (
    [
      ['maturity', stored.maturity_date],
      ['put', stored.put_date],
      ['call', stored.call_date],
    ] as const
  ).flatMap(([kind, date]) => (date ? [{ kind, date }] : []))
  let next = dates.filter((d) => d.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0]
  if (!next) next = dates.find((d) => d.kind === 'maturity')!
  return { ...stored, next_date: next?.date ?? null, next_date_kind: next?.kind ?? null }
}

/** Made-up "MOEX" dates by instrument id, applied by a price refresh. */
export const MOCK_MOEX_DATES: Record<number, Pick<Instrument, 'maturity_date' | 'put_date' | 'call_date'>> = {
  3: { maturity_date: '2034-03-07', put_date: '2027-03-17', call_date: null },
  // The call has moved since the instrument was stored, so a refresh visibly changes it.
  8: { maturity_date: '2031-06-15', put_date: null, call_date: '2028-12-15' },
}
