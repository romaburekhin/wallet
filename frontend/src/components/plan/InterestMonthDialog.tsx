import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useCurrencies, useDeleteInterestEntry, useIncomeCategories, useInterestEntries } from '@/api/hooks'
import type { components } from '@/api/schema'
import { QueryState } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { localToday } from '@/lib/dates'
import { formatAmount, monthTitle } from '@/lib/interest'
import { formatMoney, formatMonthDay, formatNumber } from '@/lib/money'
import { cn } from '@/lib/utils'
import { InterestEntryForm } from './InterestEntryForm'

type Entry = components['schemas']['InterestEntryRead']

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Unknown error')

const Th = ({ children, right }: { children: ReactNode; right?: boolean }) => (
  <th scope="col" className={cn('px-2 pb-1.5 pt-1 text-sm font-medium text-muted-foreground', right ? 'text-right' : 'text-left')}>
    {children}
  </th>
)

/**
 * The payouts of one month: a table with the month's total, and a form to add or edit one. Deleting asks inline.
 * `total` is the month's interest received from the server (null while it has no entries), never summed here. Used inside
 * the Plan page's month dialog and on the check-in's Interest step. `fallbackFocus` takes focus when "Add entry" is not
 * on screen after a button unmounts (another entry's form is open).
 */
export function InterestMonthEntries({
  year,
  month,
  total,
  today = localToday(),
  fallbackFocus,
}: {
  year: number
  month: number
  total: string | null
  today?: string
  fallbackFocus?: RefObject<HTMLButtonElement | null>
}) {
  const entries = useInterestEntries(year, month)
  const categories = useIncomeCategories()
  const currencies = useCurrencies()
  const remove = useDeleteInterestEntry()
  /** 'new' for a blank form, the entry being edited, or null when the form is closed. */
  const [form, setForm] = useState<'new' | Entry | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  // Buttons that unmount (the delete swap, the form's Save and Cancel) would drop focus to the page behind the modal, so the
  // next Tab would leave it. The wanted target is remembered and focused after the render that removed the old button.
  const addButton = useRef<HTMLButtonElement>(null)
  const trashButtons = useRef(new Map<number, HTMLButtonElement>())
  const pendingFocus = useRef<'add' | number | null>(null)
  useEffect(() => {
    const target = pendingFocus.current
    if (target === null) return
    const el = target === 'add' ? (addButton.current ?? fallbackFocus?.current) : trashButtons.current.get(target)
    if (el) {
      el.focus()
      pendingFocus.current = null
    }
  })
  const base = currencies.data?.find((c) => c.is_base)?.code ?? 'RUB'

  return (
      <QueryState query={entries} what="the entries">
        {(list) => (
          <div className="flex flex-col gap-4">
            {remove.isError && (
              <p role="alert" className="text-sm text-negative">
                Could not delete the entry. {messageOf(remove.error)}
              </p>
            )}
            {list.length === 0 ? (
              <p className="text-muted-foreground">No entries in this month yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="num w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <Th>Date</Th>
                      <Th>Category</Th>
                      <Th right>Amount</Th>
                      <Th right>Rate</Th>
                      <Th right>In {base}</Th>
                      <th scope="col" className="w-28 px-2">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {list.map((entry) => {
                      const name = `${entry.category_name} entry of ${formatMonthDay(entry.date)}`
                      const editing = typeof form === 'object' && form !== null && form.id === entry.id
                      return (
                        <tr key={entry.id} data-entry={entry.id} className={cn(editing && 'bg-muted/60')}>
                          <td className="whitespace-nowrap px-2 py-2">{formatMonthDay(entry.date)}</td>
                          <td className="px-2 py-2">
                            {entry.note ? (
                              <span title={entry.note} className="cursor-help underline decoration-dotted underline-offset-4">
                                {entry.category_name}
                              </span>
                            ) : (
                              entry.category_name
                            )}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right">{formatAmount(entry.amount, entry.ccy)}</td>
                          <td className="whitespace-nowrap px-2 py-2 text-right">{entry.rate === null ? '' : formatNumber(entry.rate)}</td>
                          <td className="whitespace-nowrap px-2 py-2 text-right font-medium">{formatMoney(entry.value_base, base)}</td>
                          <td className="px-2 py-2 text-right">
                            {confirming === entry.id ? (
                              <span key="confirm" className="inline-flex items-center gap-1.5">
                                <span className="text-muted-foreground">Delete?</span>
                                <Button
                                  size="sm"
                                  className="bg-negative text-primary-foreground"
                                  aria-label={`Confirm delete of ${name}`}
                                  autoFocus
                                  disabled={remove.isPending}
                                  onClick={() =>
                                    remove.mutate(entry.id, {
                                      onSuccess: () => {
                                        // The entry open in the form is gone: the form would only fail on save.
                                        setForm((open) => (typeof open === 'object' && open !== null && open.id === entry.id ? null : open))
                                        pendingFocus.current = 'add'
                                      },
                                      onError: () => {
                                        pendingFocus.current = entry.id
                                      },
                                      onSettled: () => setConfirming(null),
                                    })
                                  }
                                >
                                  {remove.isPending ? 'Deleting…' : 'Delete'}
                                </Button>
                                <Button size="sm" variant="outline" aria-label={`Keep ${name}`} disabled={remove.isPending}
                                  onClick={() => {
                                    pendingFocus.current = entry.id
                                    setConfirming(null)
                                  }}
                                >
                                  Keep
                                </Button>
                              </span>
                            ) : (
                              <span key="actions" className="inline-flex gap-1">
                                <Button size="icon" variant="ghost" className="size-8" aria-label={`Edit ${name}`} onClick={() => setForm(entry)}>
                                  <Pencil className="size-4" aria-hidden />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="size-8"
                                  ref={(el: HTMLButtonElement | null) => {
                                    if (el) trashButtons.current.set(entry.id, el)
                                    else trashButtons.current.delete(entry.id)
                                  }}
                                  aria-label={`Delete ${name}`}
                                  onClick={() => {
                                    remove.reset()
                                    setConfirming(entry.id)
                                  }}
                                >
                                  <Trash2 className="size-4" aria-hidden />
                                </Button>
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-border text-base font-semibold">
                      <th scope="row" colSpan={4} className="px-2 py-2 text-left">
                        Total
                      </th>
                      <td className="whitespace-nowrap px-2 py-2 text-right">{total === null ? '—' : formatMoney(total, base)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {form === null ? (
              <div>
                <Button ref={addButton} variant="outline" onClick={() => setForm('new')}>
                  <Plus className="size-4" aria-hidden />
                  Add entry
                </Button>
              </div>
            ) : (
              <QueryState query={categories} what="the categories">
                {(cats) => (
                  <QueryState query={currencies} what="the currencies">
                    {(ccys) => (
                      <InterestEntryForm
                        // A different entry (or a new one) starts from clean fields.
                        key={form === 'new' ? 'new' : form.id}
                        year={year}
                        month={month}
                        today={today}
                        categories={cats}
                        currencies={ccys}
                        editing={form === 'new' ? null : form}
                        onClose={() => {
                          pendingFocus.current = 'add'
                          setForm(null)
                        }}
                      />
                    )}
                  </QueryState>
                )}
              </QueryState>
            )}
          </div>
        )}
      </QueryState>
  )
}

/** The Plan page's month dialog around InterestMonthEntries. */
export function InterestMonthDialog({
  year,
  month,
  total,
  today,
  onClose,
}: {
  year: number
  month: number
  total: string | null
  today?: string
  onClose: () => void
}) {
  const closeButton = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open title={`${monthTitle(year, month)}: interest received`} onClose={onClose} className="max-w-3xl">
      <InterestMonthEntries year={year} month={month} total={total} today={today} fallbackFocus={closeButton} />
      <div className="flex justify-end">
        <Button ref={closeButton} variant="outline" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  )
}
