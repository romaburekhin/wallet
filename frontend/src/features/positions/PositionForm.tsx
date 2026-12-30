import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import type { components } from '@/api/schema'
import { suggestPriceSource, useCreateInstrument, useCreatePosition, useCurrencies, useInstruments, usePositions, useUpdateInstrument, useUpdatePosition } from '@/api/hooks'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, NumberField, SelectInput, TextInput } from '@/components/ui/fields'
import { ApiError } from '@/api/hooks'
import { compareDecimal } from '@/lib/money'
import { parseDecimalInput, plainDecimal } from '@/lib/numberInput'
import { RETURN_PCT_ERROR, RETURN_PCT_HINT, parseReturnPct } from '@/lib/returnPct'
import { ASSET_CLASS_LABEL, ASSET_CLASS_ORDER, NO_BANK_CLASSES, PRICED_CLASSES, PRICE_SOURCE_LABEL } from '@/lib/labels'
import { knownBanks } from '@/lib/banks'
import { BankSelect } from './BankSelect'

type Position = components['schemas']['PositionRead']
type AssetClass = components['schemas']['AssetClass']
type PriceSource = components['schemas']['PriceSource']
type Instrument = components['schemas']['InstrumentRead']

const NEW_INSTRUMENT = 'new'
/** How long the new-instrument form waits after the last keystroke before asking for a price source. */
const AUTO_SUGGEST_MS = 600
const MARKET_DOWN = 'The market source is not answering, try again later.'
const SUGGEST_FAILED = 'Could not look up a price source.'

type Suggestion = components['schemas']['PriceSourceSuggestion']

/** Edits to an existing instrument typed in the form; `id` ties them to the instrument they were typed for. */
interface InstrumentEdits {
  id: number
  name?: string
  ticker?: string
  isin?: string
  priceSource?: PriceSource
  externalId?: string
  faceValue?: string
  dates?: Partial<Record<DateKey, string>>
  /** "Use MOEX dates" was picked: the next save hands the dates back to the price refresh. */
  useMoexDates?: boolean
}

type DateKey = 'maturity_date' | 'put_date' | 'call_date'

const DATE_FIELDS: { key: DateKey; name: string }[] = [
  { key: 'maturity_date', name: 'Maturity' },
  { key: 'put_date', name: 'Put option' },
  { key: 'call_date', name: 'Call option' },
]

/** Chrome takes a typed two-digit year as 0027: a bond or deposit date before this is a typo. */
const EARLIEST_DATE = '1990-01-01'
const earlyDateError = (name: string) => `${name}: the date is before 1990. Type the year with four digits.`

/** "Use MOEX dates" counts only while the form's price source is MOEX. */
const wantsMoexDates = (edits: InstrumentEdits | null, source: PriceSource) => Boolean(edits?.useMoexDates) && source === 'moex'

/** The bond's dates: typing one makes them manual; a MOEX-priced bond can hand them back. */
function BondDateFields({
  bond,
  source,
  edits,
  onChange,
}: {
  bond: Instrument
  source: PriceSource
  edits: InstrumentEdits | null
  onChange: (change: Pick<InstrumentEdits, 'dates' | 'useMoexDates'>) => void
}) {
  const changed = changedDates(bond, edits)
  const useMoex = wantsMoexDates(edits, source)
  const hint = useMoex
    ? 'After you save, MOEX dates return on the next price refresh.'
    : Object.keys(changed).length > 0
      ? 'Dates you edit become manual: a price refresh no longer replaces them.'
      : bond.dates_manual
        ? 'Entered by hand. A price refresh leaves them alone.'
        : source === 'moex'
          ? 'From MOEX, updated on every price refresh.'
          : 'Put: you can sell the bond back. Call: the issuer can redeem it early.'
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 sm:col-span-2">
      <legend className="sr-only">Bond dates</legend>
      <div className="grid gap-4 sm:grid-cols-3">
        {DATE_FIELDS.map(({ key, name }) => (
          <Field key={key} label={`${name} (optional)`}>
            {(a) => (
              <TextInput
                {...a}
                type="date"
                className="num"
                max="9999-12-31"
                value={edits?.dates?.[key] ?? bond[key] ?? ''}
                onChange={(e) => onChange({ dates: { ...edits?.dates, [key]: e.target.value }, useMoexDates: false })}
              />
            )}
          </Field>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {bond.dates_manual && source === 'moex' && (
          <Button type="button" variant="outline" size="sm" onClick={() => onChange(useMoex ? { useMoexDates: false } : { dates: undefined, useMoexDates: true })}>
            {useMoex ? 'Keep manual dates' : 'Use MOEX dates'}
          </Button>
        )}
        <p role="status" className="text-xs text-muted-foreground">
          {hint}
        </p>
      </div>
    </fieldset>
  )
}

/** The dates that differ from the stored ones, as the PATCH sends them (an emptied field is null). */
function changedDates(bond: Instrument, edits: InstrumentEdits | null): Partial<Record<DateKey, string | null>> {
  const changed: Partial<Record<DateKey, string | null>> = {}
  for (const { key } of DATE_FIELDS) {
    const typed = edits?.dates?.[key]
    if (typed !== undefined && orNull(typed) !== (bond[key] ?? null)) changed[key] = orNull(typed)
  }
  return changed
}

interface FormState {
  name: string
  assetClass: AssetClass
  ccy: string
  institution: string
  counterparty: string
  comment: string
  /** Deposits only. */
  maturityDate: string
  /** Receivables only: the typed chance of return. */
  returnPct: string
  instrument: string // '' | instrument id | NEW_INSTRUMENT
  inInvest: boolean
  inInvestTouched: boolean
  ticker: string
  instrumentName: string
  isin: string
  faceValue: string
  priceSource: PriceSource
  externalId: string
  /** The person picked a source or an id themselves: the automatic suggestion leaves them alone. */
  sourceTouched: boolean
  /** The person typed the face value: a suggestion does not overwrite it. */
  faceTouched: boolean
}

function initial(p: Position | undefined, defaultClass: AssetClass = 'bank_cash'): FormState {
  return {
    name: p?.name ?? '',
    assetClass: p?.asset_class ?? defaultClass,
    ccy: p?.ccy ?? 'RUB',
    institution: p?.institution ?? '',
    counterparty: p?.counterparty ?? '',
    comment: p?.comment ?? '',
    maturityDate: p?.maturity_date ?? '',
    returnPct: String(p?.return_pct ?? 100),
    instrument: p?.instrument_id ? String(p.instrument_id) : '',
    inInvest: p?.in_invest_portfolio ?? false,
    inInvestTouched: false,
    ticker: '',
    instrumentName: '',
    isin: '',
    faceValue: '',
    priceSource: 'manual',
    externalId: '',
    sourceTouched: false,
    faceTouched: false,
  }
}

/** "ticker, name" in the instrument list; the ticker alone when the name only repeats it. */
const instrumentOption = (i: Instrument) => (i.name.trim().toLowerCase() === i.ticker.trim().toLowerCase() ? i.ticker : `${i.ticker}, ${i.name}`)

const orNull = (s: string) => (s.trim() === '' ? null : s.trim())

/** What the external id is for each source: the name the person looks it up under. */
const EXTERNAL_ID_LABEL: Record<PriceSource, string> = {
  moex: 'MOEX security id',
  coingecko: 'CoinGecko coin id',
  yahoo: 'Yahoo ticker',
  manual: 'External id',
}

/** Price source and, unless it is manual, the id the source knows the instrument by (required). */
function PriceSourceFields({
  source,
  externalId,
  onSource,
  onExternalId,
  error,
  finder,
}: {
  source: PriceSource
  externalId: string
  onSource: (s: PriceSource) => void
  onExternalId: (id: string) => void
  error: string | null
  finder: { canFind: boolean; finding: boolean; reason: string | null; failure: string | null; onFind: () => void }
}) {
  return (
    <>
      <Field label="Price source">
        {(a) => (
          <SelectInput {...a} value={source} onChange={(e) => onSource(e.target.value as PriceSource)}>
            {(Object.keys(PRICE_SOURCE_LABEL) as PriceSource[]).map((s) => (
              <option key={s} value={s}>
                {PRICE_SOURCE_LABEL[s]}
              </option>
            ))}
          </SelectInput>
        )}
      </Field>
      {source !== 'manual' && (
        <Field label={EXTERNAL_ID_LABEL[source]} error={error}>
          {(a) => <TextInput {...a} value={externalId} onChange={(e) => onExternalId(e.target.value)} />}
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-2">
        <Button type="button" variant="outline" size="sm" disabled={!finder.canFind || finder.finding} onClick={finder.onFind}>
          {finder.finding ? 'Looking…' : 'Find price source'}
        </Button>
        {finder.failure ? (
          <p role="alert" className="text-xs text-negative">
            {finder.failure}
          </p>
        ) : (
          finder.reason && (
            <p role="status" className="text-xs text-muted-foreground">
              {finder.reason}
            </p>
          )
        )}
      </div>
    </>
  )
}

function FormBody({
  editing,
  defaultClass,
  onClose,
  onCreated,
  onArchive,
  onSave,
}: {
  editing: Position | undefined
  defaultClass?: AssetClass
  onClose: () => void
  onCreated?: (created: Position) => void
  onArchive?: (position: Position) => Promise<unknown>
  onSave?: (run: () => Promise<void>) => Promise<void>
}) {
  const [archiving, setArchiving] = useState(false)
  const [saving, setSaving] = useState(false)
  const currencies = useCurrencies()
  const [form, setForm] = useState(() => initial(editing, defaultClass))
  const [submitted, setSubmitted] = useState(false)
  const [createdInstrumentId, setCreatedInstrumentId] = useState<number | null>(null)
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }))
  const instruments = useInstruments(form.assetClass)
  const createPosition = useCreatePosition()
  const updatePosition = useUpdatePosition()
  const createInstrument = useCreateInstrument()
  const updateInstrument = useUpdateInstrument()
  const allPositions = usePositions({ includeArchived: true })
  const [instrumentEdits, setInstrumentEdits] = useState<InstrumentEdits | null>(null)
  const [confirmingCurrency, setConfirmingCurrency] = useState(false)
  const confirmButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (confirmingCurrency) confirmButton.current?.focus()
  }, [confirmingCurrency])
  const [localError, setLocalError] = useState<string | null>(null)
  const [finding, setFinding] = useState(false)
  const [reason, setReason] = useState<string | null>(null)
  const [suggestFailure, setSuggestFailure] = useState<string | null>(null)
  // Only the latest request may apply its answer: an older one that returns late is dropped.
  const suggestSeq = useRef(0)
  const formRef = useRef<HTMLFormElement>(null)

  const priced = PRICED_CLASSES.includes(form.assetClass)
  const hasCounterparty = form.assetClass === 'receivable' || form.assetClass === 'liability'
  const pending = archiving || saving || createPosition.isPending || updatePosition.isPending || createInstrument.isPending || updateInstrument.isPending
  const hasBank = !NO_BANK_CLASSES.includes(form.assetClass)
  const isDeposit = form.assetClass === 'deposit'
  // Sent only when it says something new, and never for another class (the server clears it on reclassify).
  const maturityDate = isDeposit ? orNull(form.maturityDate) : null
  const maturityChanged = isDeposit && maturityDate !== (editing?.maturity_date ?? null)
  const isReceivable = form.assetClass === 'receivable'
  // Null when what is typed is not a share. Another class never sends one (the server resets it on reclassify).
  const returnPct = isReceivable ? parseReturnPct(form.returnPct) : 100
  const returnChanged = isReceivable && returnPct !== null && returnPct !== (editing?.return_pct ?? 100)
  const existingInstrument =
    priced && form.instrument !== '' && form.instrument !== NEW_INSTRUMENT ? instruments.data?.find((i) => String(i.id) === form.instrument) : undefined
  const edits = existingInstrument && instrumentEdits?.id === existingInstrument.id ? instrumentEdits : null
  const instrumentField = (k: 'name' | 'ticker' | 'isin') => edits?.[k] ?? (k === 'isin' ? (existingInstrument?.isin ?? '') : (existingInstrument?.[k] ?? ''))
  const setInstrumentField = (k: 'name' | 'ticker' | 'isin' | 'externalId', v: string) => {
    if (existingInstrument) setInstrumentEdits({ ...(edits ?? { id: existingInstrument.id }), [k]: v })
  }
  const instrumentFaceValue = edits?.faceValue ?? plainDecimal(existingInstrument?.face_value ?? '')
  const instrumentSource = edits?.priceSource ?? existingInstrument?.price_source ?? 'manual'
  const instrumentExternalId = edits?.externalId ?? existingInstrument?.external_id ?? ''
  const isNew = form.instrument === NEW_INSTRUMENT
  const suggestTicker = (isNew ? form.ticker : instrumentField('ticker')).trim()
  const suggestIsin = (isNew ? form.isin : instrumentField('isin')).trim()
  const suggestExternalId = (isNew ? form.externalId : instrumentExternalId).trim()
  const canSuggest = priced && suggestTicker !== '' && form.ccy !== '' && (isNew || existingInstrument !== undefined)

  async function findSource() {
    const seq = ++suggestSeq.current
    setFinding(true)
    setReason(null)
    setSuggestFailure(null)
    try {
      const found: Suggestion = await suggestPriceSource({
        asset_class: form.assetClass,
        ticker: suggestTicker,
        isin: orNull(suggestIsin),
        ccy: form.ccy,
        ...(form.assetClass === 'crypto' && suggestExternalId !== '' ? { external_id: suggestExternalId } : {}),
      })
      if (seq !== suggestSeq.current) return
      const id = found.external_id ?? ''
      if (isNew) {
        setForm((f) => ({
          ...f,
          priceSource: found.price_source,
          externalId: id,
          faceValue: f.assetClass === 'bond' && found.face_value && !f.faceTouched ? plainDecimal(found.face_value) : f.faceValue,
        }))
      } else if (existingInstrument) {
        const keepFace = form.assetClass !== 'bond' || !found.face_value || edits?.faceValue !== undefined
        setInstrumentEdits({
          ...(edits ?? { id: existingInstrument.id }),
          priceSource: found.price_source,
          externalId: id,
          ...(keepFace ? {} : { faceValue: plainDecimal(found.face_value!) }),
        })
      }
      setReason(found.reason)
    } catch (e) {
      if (seq !== suggestSeq.current) return
      setSuggestFailure(e instanceof ApiError && e.status === 502 ? MARKET_DOWN : SUGGEST_FAILED)
    } finally {
      if (seq === suggestSeq.current) setFinding(false)
    }
  }
  /** The person typed a source: an answer still on its way must not overwrite it. */
  function dropPendingSuggestion() {
    suggestSeq.current++
    setFinding(false)
  }
  const findSourceRef = useRef(findSource)
  useEffect(() => {
    findSourceRef.current = findSource
  })
  // A new security: once the ticker and currency are filled and nobody has chosen a source, look one up by itself.
  const autoSuggest = isNew && canSuggest && !form.sourceTouched
  useEffect(() => {
    if (!autoSuggest) return
    const timer = setTimeout(() => void findSourceRef.current(), AUTO_SUGGEST_MS)
    return () => {
      clearTimeout(timer)
      // Inputs changed or were cleared: an answer for the old inputs must not apply.
      // eslint-disable-next-line react-hooks/exhaustive-deps -- a counter, not a DOM ref: the latest value is the point
      suggestSeq.current++
      setFinding(false)
    }
  }, [autoSuggest, form.assetClass, form.ccy, suggestTicker, suggestIsin])
  const finder = { canFind: canSuggest, finding, reason, failure: suggestFailure, onFind: () => void findSource() }
  // An instrument saved before the rule can still be renamed: the id is checked once the source or the id is touched.
  const instrumentSourceTouched = edits?.priceSource !== undefined || edits?.externalId !== undefined
  const needsId = 'Enter an external id.'
  // Securities take their currency from the instrument, so changing it changes every position holding it.
  // (For a security the reference is the selected instrument's currency: picking another instrument moves the field.)
  const ccyChanged = Boolean(editing) && form.ccy !== (priced && existingInstrument ? existingInstrument.ccy : editing?.ccy)
  const needsCurrencyConfirm = ccyChanged && priced && existingInstrument !== undefined
  const serverError = localError ?? (editing ? updatePosition.error?.message : createPosition.error?.message) ?? createInstrument.error?.message ?? updateInstrument.error?.message ?? null

  const nameError = submitted && form.name.trim() === '' ? 'Enter a name.' : null
  const newInstrumentErrors = {
    ticker: submitted && form.instrument === NEW_INSTRUMENT && priced && form.ticker.trim() === '' ? 'Enter a ticker.' : null,
    externalId: submitted && form.instrument === NEW_INSTRUMENT && priced && form.priceSource !== 'manual' && form.externalId.trim() === '' ? needsId : null,
    name: submitted && form.instrument === NEW_INSTRUMENT && priced && form.instrumentName.trim() === '' ? 'Enter a name.' : null,
  }

  async function submit(e: FormEvent | MouseEvent, confirmed = false) {
    e.preventDefault()
    setSubmitted(true)
    setLocalError(null)
    if (form.name.trim() === '' || returnPct === null) return
    if (editing && edits && (edits.name?.trim() === '' || edits.ticker?.trim() === '')) {
      setLocalError('The instrument needs a name and a ticker.')
      return
    }
    if (editing && existingInstrument && form.assetClass === 'bond' && edits?.faceValue?.trim()) {
      const face = parseDecimalInput(edits.faceValue)
      if (!face.ok) {
        setLocalError(`Face value: ${face.error}`)
        return
      }
    }
    // A half-typed date reads as empty, which would clear the stored one.
    if ([...(formRef.current?.querySelectorAll<HTMLInputElement>('input[type="date"]') ?? [])].some((i) => i.validity.badInput)) {
      setLocalError('Finish the date or clear the field.')
      return
    }
    if (editing && existingInstrument && form.assetClass === 'bond' && !wantsMoexDates(edits, instrumentSource)) {
      const changed = changedDates(existingInstrument, edits)
      const early = DATE_FIELDS.find(({ key }) => changed[key] && changed[key] < EARLIEST_DATE)
      if (early) {
        setLocalError(earlyDateError(early.name))
        return
      }
    }
    if (maturityChanged && maturityDate !== null && maturityDate < EARLIEST_DATE) {
      setLocalError(earlyDateError('Maturity date'))
      return
    }
    if (editing && existingInstrument && instrumentSourceTouched && instrumentSource !== 'manual' && instrumentExternalId.trim() === '') return
    if (needsCurrencyConfirm && !confirmed) {
      setConfirmingCurrency(true)
      return
    }
    setConfirmingCurrency(false)
    let instrumentId: number | null = null
    if (priced && form.instrument === NEW_INSTRUMENT) {
      if (!form.ticker.trim() || !form.instrumentName.trim()) return
      if (form.priceSource !== 'manual' && form.externalId.trim() === '') return
      if (createdInstrumentId !== null) instrumentId = createdInstrumentId
      else {
        try {
          let faceValue: string | null = null
          if (form.assetClass === 'bond' && form.faceValue.trim() !== '') {
            const parsed = parseDecimalInput(form.faceValue)
            if (!parsed.ok) {
              setLocalError(`Face value: ${parsed.error}`)
              return
            }
            faceValue = parsed.value
          }
          const created = await createInstrument.mutateAsync({
            asset_class: form.assetClass,
            ticker: form.ticker.trim(),
            name: form.instrumentName.trim(),
            ccy: form.ccy,
            isin: orNull(form.isin),
            face_value: faceValue,
            price_source: form.priceSource,
            external_id: form.priceSource === 'manual' ? null : orNull(form.externalId),
          })
          setCreatedInstrumentId(created.id)
          instrumentId = created.id
        } catch {
          return // the error shows inline; nothing was created
        }
      }
    } else if (priced && form.instrument !== '') {
      instrumentId = Number(form.instrument)
    }

    try {
      if (editing) {
        const save = async () => {
          if (priced && existingInstrument) {
            const patch: components['schemas']['InstrumentUpdate'] = {}
            if (edits?.name !== undefined && edits.name.trim() !== existingInstrument.name) patch.name = edits.name.trim()
            if (edits?.ticker !== undefined && edits.ticker.trim() !== existingInstrument.ticker) patch.ticker = edits.ticker.trim()
            if (edits?.isin !== undefined && orNull(edits.isin) !== (existingInstrument.isin ?? null)) patch.isin = orNull(edits.isin)
            if (ccyChanged) patch.ccy = form.ccy
            if (form.assetClass === 'bond' && edits?.faceValue !== undefined) {
              const face = edits.faceValue.trim() === '' ? null : parseDecimalInput(edits.faceValue)
              const next = face !== null && face.ok ? face.value : null
              const before = existingInstrument.face_value ?? null
              if (next === null ? before !== null : before === null || compareDecimal(next, before) !== 0) patch.face_value = next
            }
            if (edits?.priceSource !== undefined && edits.priceSource !== existingInstrument.price_source) patch.price_source = edits.priceSource
            if (edits?.externalId !== undefined && orNull(edits.externalId) !== (existingInstrument.external_id ?? null)) patch.external_id = orNull(edits.externalId)
            if (form.assetClass === 'bond') {
              if (wantsMoexDates(edits, instrumentSource)) patch.dates_manual = false
              else Object.assign(patch, changedDates(existingInstrument, edits))
            }
            if (Object.keys(patch).length) await updateInstrument.mutateAsync({ id: existingInstrument.id, body: patch })
          }
          await updatePosition.mutateAsync({
            id: editing.id,
            body: {
              name: form.name.trim(),
              asset_class: form.assetClass,
              // Hidden classes keep whatever bank they have.
              ...(hasBank ? { institution: orNull(form.institution) } : {}),
              // Securities change currency through their instrument (above).
              ...(ccyChanged && !priced ? { ccy: form.ccy } : {}),
              counterparty: hasCounterparty ? orNull(form.counterparty) : null,
              instrument_id: priced ? instrumentId : null,
              // Only when it changed: the server syncs the open draft's row whenever the field is sent.
              ...(form.inInvest !== editing.in_invest_portfolio ? { in_invest_portfolio: form.inInvest } : {}),
              comment: orNull(form.comment),
              ...(maturityChanged ? { maturity_date: maturityDate } : {}),
              ...(returnChanged ? { return_pct: returnPct } : {}),
            },
          })
        }
        if (onSave) {
          setSaving(true)
          try {
            await onSave(save)
          } finally {
            setSaving(false)
          }
        } else await save()
      } else {
        const created = await createPosition.mutateAsync({
          name: form.name.trim(),
          asset_class: form.assetClass,
          ccy: form.ccy,
          institution: hasBank ? orNull(form.institution) : null,
          counterparty: hasCounterparty ? orNull(form.counterparty) : null,
          instrument_id: priced ? instrumentId : null,
          comment: orNull(form.comment),
          ...(isDeposit ? { maturity_date: maturityDate } : {}),
          return_pct: returnPct, // 100 for every other class
          // Left out unless touched: the server then applies its class-dependent default.
          ...(form.inInvestTouched ? { in_invest_portfolio: form.inInvest } : {}),
        })
        onCreated?.(created)
      }
      onClose()
    } catch (e) {
      // Mutation errors show through serverError; a failure of the wrapper (a queued change before it) has no mutation.
      if (onSave && editing) setLocalError(e instanceof Error ? e.message : 'Could not save')
    }
  }

  return (
    <form ref={formRef} onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
      <Field label="Name" error={nameError}>
        {(a) => <TextInput {...a} value={form.name} onChange={(e) => set('name', e.target.value)} data-autofocus />}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Asset class" hint={editing && form.assetClass !== editing.asset_class ? 'Applies from now on. Past snapshots keep the old class.' : undefined}>
          {(a) => (
            <SelectInput {...a} value={form.assetClass} onChange={(e) =>
              // The maturity date and Return % start over from the stored ones, so nothing typed for another class is left behind.
              setForm((f) => ({ ...f, assetClass: e.target.value as AssetClass, maturityDate: editing?.maturity_date ?? '', returnPct: String(editing?.return_pct ?? 100) }))
            }>
              {ASSET_CLASS_ORDER.map((c) => (
                <option key={c} value={c}>
                  {ASSET_CLASS_LABEL[c]}
                </option>
              ))}
            </SelectInput>
          )}
        </Field>
        <Field
          label="Currency"
          hint={
            editing && priced
              ? existingInstrument
                ? 'Changes the currency of the security for every position holding it.'
                : 'A security takes its currency from its instrument.'
              : editing
                ? 'Fixes the currency from now on. Past snapshots keep theirs.'
                : undefined
          }
        >
          {(a) => (
            <SelectInput {...a} value={form.ccy} disabled={Boolean(editing && priced && !existingInstrument)} onChange={(e) => set('ccy', e.target.value)}>
              {(currencies.data ?? [{ code: form.ccy }]).map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </SelectInput>
          )}
        </Field>
      </div>
      {hasBank && (
        <Field label="Bank (optional)">
          {(a) => (
            <BankSelect
              id={a.id}
              label="Bank"
              value={form.institution === '' ? null : form.institution}
              banks={knownBanks(allPositions.data)}
              onChange={(bank) => set('institution', bank ?? '')}
            />
          )}
        </Field>
      )}
      {hasCounterparty && (
        <Field label="Counterparty (optional)">{(a) => <TextInput {...a} value={form.counterparty} onChange={(e) => set('counterparty', e.target.value)} />}</Field>
      )}
      {isReceivable && (
        <Field label="Return %" hint={RETURN_PCT_HINT} error={submitted && returnPct === null ? RETURN_PCT_ERROR : null}>
          {(a) => <TextInput {...a} inputMode="numeric" autoComplete="off" className="num" value={form.returnPct} onChange={(e) => set('returnPct', e.target.value)} />}
        </Field>
      )}
      {isDeposit && (
        <Field label="Maturity date (optional)">
          {(a) => <TextInput {...a} type="date" className="num" max="9999-12-31" value={form.maturityDate} onChange={(e) => set('maturityDate', e.target.value)} />}
        </Field>
      )}
      {priced && (
        <div className="flex flex-col gap-4 rounded-(--radius) bg-muted/50 p-4">
          <Field label="Instrument">
            {(a) => (
              <SelectInput {...a} value={form.instrument} onChange={(e) => {
                  const picked = instruments.data?.find((i) => String(i.id) === e.target.value)
                  setForm((f) => ({ ...f, instrument: e.target.value, ccy: picked ? picked.ccy : f.ccy }))
                }}
              >
                <option value="">None yet</option>
                {(instruments.data ?? []).map((i) => (
                  <option key={i.id} value={i.id}>
                    {instrumentOption(i)}
                  </option>
                ))}
                <option value={NEW_INSTRUMENT}>Create a new instrument…</option>
              </SelectInput>
            )}
          </Field>
          {existingInstrument && editing && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Instrument name">
                {(a) => <TextInput {...a} value={instrumentField('name')} onChange={(e) => setInstrumentField('name', e.target.value)} />}
              </Field>
              <Field label="Ticker">
                {(a) => <TextInput {...a} value={instrumentField('ticker')} onChange={(e) => setInstrumentField('ticker', e.target.value)} />}
              </Field>
              <Field label="ISIN (optional)">
                {(a) => <TextInput {...a} value={instrumentField('isin')} onChange={(e) => setInstrumentField('isin', e.target.value)} />}
              </Field>
              {form.assetClass === 'bond' && (
                <NumberField
                  label="Face value (optional)"
                  value={instrumentFaceValue}
                  onValue={(t) => setInstrumentEdits({ ...(edits ?? { id: existingInstrument.id }), faceValue: t })}
                  allowEmpty
                  forceError={submitted}
                />
              )}
              {form.assetClass === 'bond' && (
                <BondDateFields
                  bond={existingInstrument}
                  source={instrumentSource}
                  edits={edits}
                  onChange={(change) => setInstrumentEdits({ ...(edits ?? { id: existingInstrument.id }), ...change })}
                />
              )}
              <PriceSourceFields
                source={instrumentSource}
                externalId={instrumentExternalId}
                onSource={(v) => existingInstrument && setInstrumentEdits({ ...(edits ?? { id: existingInstrument.id }), priceSource: v })}
                finder={finder}
                onExternalId={(v) => setInstrumentField('externalId', v)}
                error={submitted && instrumentSourceTouched && instrumentSource !== 'manual' && instrumentExternalId.trim() === '' ? needsId : null}
              />
              <p className="self-end text-xs text-muted-foreground">Name, ticker and ISIN belong to the instrument and change for every position holding it.</p>
            </div>
          )}
          {form.instrument === NEW_INSTRUMENT && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Ticker" error={newInstrumentErrors.ticker}>
                {(a) => <TextInput {...a} value={form.ticker} onChange={(e) => set('ticker', e.target.value)} />}
              </Field>
              <Field label="Instrument name" error={newInstrumentErrors.name}>
                {(a) => <TextInput {...a} value={form.instrumentName} onChange={(e) => set('instrumentName', e.target.value)} />}
              </Field>
              <Field label="ISIN (optional)">{(a) => <TextInput {...a} value={form.isin} onChange={(e) => set('isin', e.target.value)} />}</Field>
              <PriceSourceFields
                source={form.priceSource}
                externalId={form.externalId}
                onSource={(v) => {
                  dropPendingSuggestion()
                  setForm((f) => ({ ...f, priceSource: v, sourceTouched: true }))
                }}
                onExternalId={(v) => {
                  dropPendingSuggestion()
                  setForm((f) => ({ ...f, externalId: v, sourceTouched: true }))
                }}
                finder={finder}
                error={newInstrumentErrors.externalId}
              />
              {form.assetClass === 'bond' && (
                <NumberField label="Face value (optional)" value={form.faceValue} onValue={(t) => setForm((f) => ({ ...f, faceValue: t, faceTouched: true }))} allowEmpty forceError={submitted} />
              )}
            </div>
          )}
        </div>
      )}
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-(--primary)"
          checked={form.inInvest}
          onChange={(e) => setForm((f) => ({ ...f, inInvest: e.target.checked, inInvestTouched: true }))}
        />
        <span>
          <span className="font-medium">In the investment portfolio</span>
          <span className="block text-muted-foreground">
            {form.inInvestTouched || editing ? 'Counts toward plan vs actual.' : 'Left as is: bonds, RUB deposits and RUB shares are included by default.'}
          </span>
        </span>
      </label>
      <Field label="Comment (optional)">{(a) => <TextInput {...a} value={form.comment} onChange={(e) => set('comment', e.target.value)} />}</Field>
      {serverError && (
        <p role="alert" className="text-negative">
          {serverError}
        </p>
      )}
      {confirmingCurrency && existingInstrument && (
        <div role="alertdialog" aria-label="Confirm currency change" className="flex flex-col gap-3 rounded-(--radius) border border-negative/60 p-4 text-sm">
          <p>
            Change the currency of {existingInstrument.name} to {form.ccy}? This changes it for every position holding this security. Balances keep their
            numbers and are revalued at the new rate.
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmingCurrency(false)}>
              Keep {editing?.ccy}
            </Button>
            <Button type="button" ref={confirmButton} onClick={(e) => void submit(e, true)}>
              Change currency
            </Button>
          </div>
        </div>
      )}
      <div className={confirmingCurrency ? 'hidden' : 'flex flex-wrap justify-end gap-2'}>
        {editing && editing.is_active && onArchive && (
          <Button
            type="button"
            variant="ghost"
            className="mr-auto"
            disabled={pending}
            onClick={() => {
              setArchiving(true)
              // The caller shows a failure itself; either way the dialog is done.
              void onArchive(editing).catch(() => undefined).finally(onClose)
            }}
          >
            {archiving ? 'Archiving…' : 'Archive position'}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : editing ? 'Save changes' : 'Add position'}
        </Button>
      </div>
    </form>
  )
}

/** Add (editing undefined) or edit a position in a dialog. The form state resets on every open. */
export function PositionDialog({
  open,
  editing,
  defaultClass,
  onClose,
  onCreated,
  onArchive,
  onSave,
}: {
  open: boolean
  editing: Position | undefined
  /** Add mode only: the asset class the form starts with (default: bank accounts). */
  defaultClass?: AssetClass
  onClose: () => void
  /** Called with the new position after it was created (add mode only). */
  onCreated?: (created: Position) => void
  /** Edit mode only: shows an "Archive position" action; the dialog closes when the returned promise settles. */
  onArchive?: (position: Position) => Promise<unknown>
  /** Edit mode only: runs the dialog's PATCHes (resolves when saved, rejects with the error). The check-in queues them. */
  onSave?: (run: () => Promise<void>) => Promise<void>
}) {
  return (
    <Dialog open={open} title={editing ? `Edit ${editing.name}` : 'Add a position'} onClose={onClose} className="max-w-xl">
      <FormBody key={editing?.id ?? 'new'} editing={editing} defaultClass={defaultClass} onClose={onClose} onCreated={onCreated} onArchive={onArchive} onSave={onSave} />
    </Dialog>
  )
}
