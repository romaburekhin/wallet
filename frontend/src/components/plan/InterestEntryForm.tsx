import { useState, type FormEvent } from 'react'
import { useCreateIncomeCategory, useCreateInterestEntry, useSuggestedRate, useUpdateInterestEntry } from '@/api/hooks'
import type { components } from '@/api/schema'
import { Button } from '@/components/ui/button'
import { Field, NumberField, SelectInput, TextInput } from '@/components/ui/fields'
import { isIsoDate } from '@/lib/dates'
import { defaultEntryDate, monthEnd, monthStart, monthTitle, valueInBase } from '@/lib/interest'
import { compareDecimal, formatMoney } from '@/lib/money'
import { editableDecimal, parseDecimalInput } from '@/lib/numberInput'

type S = components['schemas']

const NEW_CATEGORY = 'new'

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Unknown error')
const fractionDigits = (value: string) => (value.split('.')[1] ?? '').length

/**
 * Adds a payout to a plan month, or edits one. The currency follows the category's default until it is changed by
 * hand; for a foreign currency the bank rate is prefilled from the server's suggestion until it is typed. The RUB value
 * shown is amount x rate rounded half up, like the server's. `onClose` runs after a save and on Cancel.
 */
export function InterestEntryForm({
  year,
  month,
  today,
  categories,
  currencies,
  editing,
  onClose,
}: {
  year: number
  month: number
  today: string
  categories: S['IncomeCategoryRead'][]
  currencies: S['CurrencyRead'][]
  /** The entry being edited; null adds a new one. */
  editing: S['InterestEntryRead'] | null
  onClose: () => void
}) {
  const base = currencies.find((c) => c.is_base)?.code ?? 'RUB'
  const [date, setDate] = useState(editing?.date ?? defaultEntryDate(year, month, today))
  const [categoryId, setCategoryId] = useState<number | null>(editing?.category_id ?? null)
  const [ccy, setCcy] = useState(editing?.ccy ?? base)
  /** Once the currency was picked by hand, a category change leaves it alone. */
  const [ccyByHand, setCcyByHand] = useState(editing !== null)
  const [amount, setAmount] = useState(editing ? editableDecimal(editing.amount) : '')
  const [typedRate, setTypedRate] = useState(editing?.rate ? editableDecimal(editing.rate) : '')
  /** Until the rate is typed, the field shows the server's suggestion for the currency and date. */
  const [rateByHand, setRateByHand] = useState(editing !== null)
  const [note, setNote] = useState(editing?.note ?? '')
  const [problems, setProblems] = useState<Partial<Record<'date' | 'category' | 'amount' | 'rate', string>>>({})
  const [addingCategory, setAddingCategory] = useState(false)
  const create = useCreateInterestEntry()
  const update = useUpdateInterestEntry()
  const saving = create.isPending || update.isPending
  const saveError = create.isError ? create.error : update.isError ? update.error : null

  const foreign = ccy !== base
  // No lookup while a rate is typed (or the entry being edited already has one): the suggestion would not be shown.
  const suggestion = useSuggestedRate(foreign && !rateByHand ? ccy : undefined, isIsoDate(date) ? date : undefined)
  const rate = rateByHand ? typedRate : suggestion.data ? editableDecimal(suggestion.data.rate) : ''

  const parsedAmount = parseDecimalInput(amount)
  const parsedRate = parseDecimalInput(rate)
  const rateUsable = parsedRate.ok && compareDecimal(parsedRate.value, '0') > 0
  const liveValue = parsedAmount.ok && (!foreign || (parsedRate.ok && rateUsable)) ? valueInBase(parsedAmount.value, foreign && parsedRate.ok ? parsedRate.value : null) : null

  function pickCategory(value: string) {
    if (value === NEW_CATEGORY) return setAddingCategory(true)
    setProblems((p) => ({ ...p, category: undefined }))
    const id = value === '' ? null : Number(value)
    setCategoryId(id)
    selectDefaultCurrency(categories.find((c) => c.id === id)?.default_ccy)
  }

  function selectDefaultCurrency(code: string | undefined) {
    if (code === undefined || ccyByHand || code === ccy) return
    setCcy(code)
    setRateByHand(false)
  }

  function pickCurrency(code: string) {
    setCcy(code)
    setCcyByHand(true)
    setRateByHand(false)
    setProblems((p) => ({ ...p, rate: undefined }))
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    const found: typeof problems = {}
    if (!isIsoDate(date) || date < monthStart(year, month) || date > monthEnd(year, month)) found.date = `Pick a date in ${monthTitle(year, month)}.`
    if (categoryId === null) found.category = 'Choose a category.'
    if (!parsedAmount.ok) found.amount = amount.trim() === '' ? 'Enter an amount.' : parsedAmount.error
    else if (fractionDigits(parsedAmount.value) > 4) found.amount = 'Use at most 4 decimal places.'
    if (foreign) {
      if (rate.trim() === '') found.rate = `Enter the bank rate for ${ccy}.`
      else if (!parsedRate.ok) found.rate = parsedRate.error
      else if (!rateUsable) found.rate = 'The rate must be greater than 0.'
      else if (fractionDigits(parsedRate.value) > 8) found.rate = 'Use at most 8 decimal places.'
    }
    setProblems(found)
    if (Object.keys(found).length || categoryId === null || !parsedAmount.ok) return
    const body: S['InterestEntryWrite'] = {
      date,
      category_id: categoryId,
      amount: parsedAmount.value,
      ccy,
      rate: foreign && parsedRate.ok ? parsedRate.value : null,
      note: note.trim() === '' ? null : note.trim(),
    }
    const done = { onSuccess: onClose }
    if (editing) update.mutate({ id: editing.id, body }, done)
    else create.mutate(body, done)
  }

  return (
    <form aria-label="Interest entry" noValidate onSubmit={submit} className="flex flex-col gap-4 rounded-(--radius) border border-border p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" error={problems.date}>
          {(a) => (
            <TextInput
              {...a}
              type="date"
              className="num"
              min={monthStart(year, month)}
              max={monthEnd(year, month)}
              value={date}
              onChange={(e) => {
                setDate(e.target.value)
                setProblems((p) => ({ ...p, date: undefined }))
              }}
            />
          )}
        </Field>
        <Field label="Category" error={problems.category}>
          {(a) => (
            <SelectInput {...a} autoFocus value={categoryId === null ? '' : String(categoryId)} onChange={(e) => pickCategory(e.target.value)}>
              <option value="">Choose a category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value={NEW_CATEGORY}>+ New category…</option>
            </SelectInput>
          )}
        </Field>
        {addingCategory && (
          <NewCategory
            defaultCcy={ccy}
            currencies={currencies}
            onCancel={() => setAddingCategory(false)}
            onCreated={(category) => {
              setAddingCategory(false)
              setCategoryId(category.id)
              setProblems((p) => ({ ...p, category: undefined }))
              selectDefaultCurrency(category.default_ccy)
            }}
          />
        )}
        <NumberField
          label="Amount"
          value={amount}
          onValue={(text) => {
            setAmount(text)
            setProblems((p) => ({ ...p, amount: undefined }))
          }}
          error={problems.amount}
        />
        <Field label="Currency">
          {(a) => (
            <SelectInput {...a} value={ccy} onChange={(e) => pickCurrency(e.target.value)}>
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </SelectInput>
          )}
        </Field>
        {foreign && (
          <NumberField
            label={`Bank rate (${base} per ${ccy})`}
            value={rate}
            onValue={(text) => {
              setTypedRate(text)
              setRateByHand(true)
              setProblems((p) => ({ ...p, rate: undefined }))
            }}
            error={problems.rate}
          />
        )}
        <div className="flex flex-col gap-1.5 text-sm sm:col-start-2">
          <span className="font-medium">In {base}</span>
          <output aria-live="polite" className="num flex h-10 items-center text-xl font-medium">
            {liveValue === null ? '—' : formatMoney(liveValue, base)}
          </output>
        </div>
        <Field label="Note (optional)" className="sm:col-span-2">
          {(a) => <TextInput {...a} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </div>
      {saveError && (
        <p role="alert" className="text-sm text-negative">
          Could not save the entry. {messageOf(saveError)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save entry'}
        </Button>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

/** A name and a default currency; a duplicate name comes back from the server and is shown under the name field. */
function NewCategory({
  defaultCcy,
  currencies,
  onCancel,
  onCreated,
}: {
  defaultCcy: string
  currencies: S['CurrencyRead'][]
  onCancel: () => void
  onCreated: (category: S['IncomeCategoryRead']) => void
}) {
  const [name, setName] = useState('')
  const [ccy, setCcy] = useState(defaultCcy)
  const [problem, setProblem] = useState<string | null>(null)
  const create = useCreateIncomeCategory()

  function add() {
    if (create.isPending) return
    if (name.trim() === '') return setProblem('Enter a name.')
    setProblem(null)
    create.mutate({ name: name.trim(), default_ccy: ccy }, { onSuccess: onCreated, onError: (e) => setProblem(messageOf(e)) })
  }

  return (
    <div role="group" aria-label="New category" className="flex flex-col gap-3 rounded-(--radius) bg-muted/50 p-3 sm:col-span-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Category name" error={problem}>
          {(a) => (
            <TextInput
              {...a}
              autoFocus
              maxLength={60}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setProblem(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  add()
                }
              }}
            />
          )}
        </Field>
        <Field label="Default currency">
          {(a) => (
            <SelectInput {...a} value={ccy} onChange={(e) => setCcy(e.target.value)}>
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </SelectInput>
          )}
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={add} disabled={create.isPending}>
          {create.isPending ? 'Adding…' : 'Add category'}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={create.isPending}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
