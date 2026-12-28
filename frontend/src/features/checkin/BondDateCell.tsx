import type { components } from '@/api/schema'
import { bondDatesText } from '@/lib/bondDates'
import { moscowToday } from '@/lib/dates'
import { formatDate } from '@/lib/money'

type Instrument = components['schemas']['InstrumentRead']

const KIND_LABEL: Record<components['schemas']['BondDateKind'], string> = { maturity: 'maturity', put: 'put', call: 'call' }

/**
 * The bond's next key date as the API computed it. A put or call date says so in words under the date; the tooltip and the
 * screen-reader text list every known date.
 */
export function BondDateCell({ bond }: { bond: Instrument | undefined }) {
  const date = bond?.next_date
  if (!bond || !date) {
    return (
      <span className="block pt-2 text-muted-foreground">
        <span aria-hidden>—</span>
        <span className="sr-only">No date known</span>
      </span>
    )
  }
  const full = bondDatesText(bond) ?? formatDate(date)
  // A past date is only ever sent for a redeemed bond (its maturity).
  const matured = bond.next_date_kind === 'maturity' && date < moscowToday()
  const early = bond.next_date_kind === 'put' || bond.next_date_kind === 'call' ? bond.next_date_kind : null
  return (
    <span className="block pt-2" title={full}>
      <span aria-hidden>
        <span className={matured ? 'block text-muted-foreground' : 'num block whitespace-nowrap'}>{matured ? 'Matured' : formatDate(date)}</span>
        {early && <span className="mt-0.5 inline-block rounded-sm border border-current px-1 text-[11px] leading-4 text-muted-foreground">{early}</span>}
      </span>
      {/* Read aloud: the next date and its kind first, then every date. */}
      <span className="sr-only">{`${matured ? 'Matured' : 'Next'}: ${KIND_LABEL[bond.next_date_kind ?? 'maturity']} ${formatDate(date)}. ${full}`}</span>
    </span>
  )
}
