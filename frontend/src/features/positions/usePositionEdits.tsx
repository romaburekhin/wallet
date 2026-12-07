import { useState, type ReactNode } from 'react'
import type { components } from '@/api/schema'
import { ApiError, updateInstrument, updatePosition } from '@/api/hooks'
import { ConfirmDialog } from '@/components/ui/dialog'

type Position = components['schemas']['PositionRead']
type Instrument = components['schemas']['InstrumentRead']

/** Runs a change and resolves to whether it went through. The check-in passes its mutation queue here. */
export type RunChange = (fn: () => Promise<unknown>) => Promise<boolean>

export type CurrencyOwner = { kind: 'instrument'; instrument: Instrument } | { kind: 'position' } | { kind: 'locked' }

/** Securities and crypto take their currency from the instrument; every other class owns it. */
export function currencyOwner(position: Position, instruments: Map<number, Instrument>): CurrencyOwner {
  if (position.instrument_id == null) return { kind: 'position' }
  const instrument = instruments.get(position.instrument_id)
  // The instrument has not loaded (yet): nothing can be changed safely.
  return instrument ? { kind: 'instrument', instrument } : { kind: 'locked' }
}

/** A rejected currency change usually means the week has no rate for the new currency: say where to get one. */
async function withRateHint<T>(change: () => Promise<T>): Promise<T> {
  try {
    return await change()
  } catch (e) {
    if (e instanceof ApiError && e.status === 422) {
      throw new Error(`${e.message}. If a rate is missing, add it on the Rates step or use "Refresh from CBR".`)
    }
    throw e
  }
}

type Asking = { kind: 'position'; position: Position; ccy: string } | { kind: 'instrument'; instrument: Instrument; ccy: string }

/**
 * Currency and bank changes of positions, used by the check-in table.
 * - Every currency change asks first (in the page, never window.confirm), so a stray arrow key on a focused
 *   select can never change anything by itself.
 * - Non-securities: PATCH the position. Securities: PATCH the instrument, which changes every position holding it.
 * - Bank: PATCH the position's institution (a dropdown pick is a deliberate choice, no confirmation).
 * Render `confirmation` once somewhere on the page.
 */
export function usePositionEdits(run: RunChange, instruments: Map<number, Instrument>) {
  const [asking, setAsking] = useState<Asking | null>(null)

  function requestCurrency(position: Position, ccy: string) {
    if (ccy === position.ccy) return
    const owner = currencyOwner(position, instruments)
    if (owner.kind === 'locked') return
    setAsking(owner.kind === 'instrument' ? { kind: 'instrument', instrument: owner.instrument, ccy } : { kind: 'position', position, ccy })
  }

  function requestBank(position: Position, bank: string | null) {
    if ((position.institution ?? null) === bank) return
    void run(() => updatePosition(position.id, { institution: bank }))
  }

  const title = asking ? `Change the currency of ${asking.kind === 'instrument' ? asking.instrument.name : asking.position.name}?` : 'Change currency?'
  const description = !asking
    ? ''
    : asking.kind === 'instrument'
      ? `This changes the currency of the security to ${asking.ccy} for every position holding it. Balances keep their numbers and are revalued at the new rate.`
      : `The balance keeps its number and is revalued at the ${asking.ccy} rate. It applies from now on; past weeks keep their currency.`

  const confirmation: ReactNode = (
    <ConfirmDialog
      open={asking !== null}
      title={title}
      description={description}
      confirmLabel="Change currency"
      onClose={() => setAsking(null)}
      onConfirm={() => {
        const change = asking
        setAsking(null)
        if (!change) return
        if (change.kind === 'instrument') void run(() => withRateHint(() => updateInstrument(change.instrument.id, { ccy: change.ccy })))
        else void run(() => withRateHint(() => updatePosition(change.position.id, { ccy: change.ccy })))
      }}
    />
  )

  return { requestCurrency, requestBank, confirmation }
}
