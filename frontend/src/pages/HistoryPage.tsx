import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useDeleteFinalSnapshot, useReopenSnapshot, useSnapshot, useSnapshots } from '@/api/hooks'
import type { components } from '@/api/schema'
import { BreakdownSections } from '@/components/BreakdownBars'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardTitle } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { EmptyNotice, PageHeader, QueryState } from '@/components/page'
import { classBreakdown, currencyBreakdown } from '@/lib/breakdowns'
import { SOURCE_LABEL } from '@/lib/labels'
import { formatDate, formatMoney, isNegative } from '@/lib/money'
import { cn } from '@/lib/utils'

type SnapshotSummary = components['schemas']['SnapshotSummary']

const REOPEN_REASON = 'Reopened from History'

function ReopenControl({ id }: { id: number }) {
  const navigate = useNavigate()
  const reopen = useReopenSnapshot()
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={reopen.isPending}
        // mutateAsync: the list refetch can re-render this view before per-call callbacks would run.
        onClick={() => void reopen.mutateAsync({ id, reason: REOPEN_REASON }).then(() => navigate('/check-in'), () => undefined)}
      >
        {reopen.isPending ? 'Reopening…' : 'Reopen'}
      </Button>
      {reopen.isError && (
        <p role="alert" className="basis-full text-right text-sm text-negative">
          {reopen.error.message}
        </p>
      )}
    </>
  )
}

/** The week to show after `id` is gone: the next older one in the list (newest first), else the next newer one. */
function nearestRemaining(list: SnapshotSummary[], id: number): number | undefined {
  const i = list.findIndex((s) => s.id === id)
  if (i < 0) return undefined
  return (list[i + 1] ?? list[i - 1])?.id
}

function DeleteControl({ id, date }: { id: number; date: string }) {
  const navigate = useNavigate()
  const snapshots = useSnapshots()
  const remove = useDeleteFinalSnapshot()
  const [open, setOpen] = useState(false)
  const close = () => {
    setOpen(false)
    remove.reset()
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Delete
      </Button>
      <ConfirmDialog
        open={open}
        title={`Delete ${formatDate(date)}?`}
        description="The week and all its rows are removed for good. This cannot be undone."
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        error={remove.isError ? remove.error.message : null}
        onClose={close}
        onConfirm={() => {
          const next = snapshots.data ? nearestRemaining(snapshots.data, id) : undefined
          // mutateAsync: the reload after the delete re-renders this view; the failure is shown through remove.error.
          void remove
            .mutateAsync({ id, onDeleted: () => navigate(next === undefined ? '/history' : `/history/${next}`, { replace: true }) })
            .then(() => setOpen(false), () => undefined)
        }}
      />
    </>
  )
}

function SnapshotDetailView({ id }: { id: number }) {
  const query = useSnapshot(id)
  return (
    <QueryState query={query} what="the snapshot">
      {(d) => (
        <div className="flex flex-col gap-(--gap)">
          <Card className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-2xl">{formatDate(d.date)}</h2>
              <Badge variant={d.source === 'app' ? 'primary' : 'default'}>{SOURCE_LABEL[d.source]}</Badge>
              {d.status === 'draft' && <Badge variant="outline">draft</Badge>}
              <span className="ml-auto">
                {d.status === 'final' && (
                  <span className="flex flex-wrap items-center justify-end gap-2">
                    {d.items.length > 0 && d.items.every((i) => i.position_id !== null) ? (
                      <ReopenControl id={d.id} />
                    ) : (
                      <span className="text-sm text-muted-foreground">Per-class import, cannot be reopened</span>
                    )}
                    <DeleteControl key={d.id} id={d.id} date={d.date} />
                  </span>
                )}
                {d.status === 'draft' && (
                  <Button asChild size="sm">
                    <Link to="/check-in">Continue check-in</Link>
                  </Button>
                )}
              </span>
            </div>
            {d.note && <p className="text-muted-foreground">{d.note}</p>}
            <dl className="grid gap-4 sm:grid-cols-3">
              {[
                ['Assets', d.totals.assets_base],
                ['Liabilities', d.totals.liabilities_base],
                ['Net worth', d.totals.net_worth_base],
              ].map(([label, v]) => (
                <div key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className={cn('num text-2xl', isNegative(v) && 'text-negative')}>
                    {formatMoney(v, 'RUB', { digits: 0 })}
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
          <div className="grid gap-(--gap) xl:grid-cols-2">
            <Card className="flex flex-col gap-4">
              <CardTitle>By asset class</CardTitle>
              <BreakdownSections {...classBreakdown(d)} />
            </Card>
            <Card className="flex flex-col gap-4">
              <CardTitle>By currency</CardTitle>
              <BreakdownSections {...currencyBreakdown(d)} />
            </Card>
          </div>
        </div>
      )}
    </QueryState>
  )
}

export function HistoryPage() {
  const params = useParams()
  const selected = params.id ? Number(params.id) : undefined
  const snapshots = useSnapshots()

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-(--gap)">
      <PageHeader title="History" subtitle="All snapshots, newest first. Pick a week to see what it was made of." />
      <div className="grid items-start gap-(--gap) lg:grid-cols-[minmax(18rem,22rem)_1fr]">
        <Card className="p-2! lg:sticky lg:top-6 lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto">
          <QueryState query={snapshots} what="snapshots">
            {(list) =>
              list.length === 0 ? (
                <EmptyNotice>No snapshots yet.</EmptyNotice>
              ) : (
                <ul className="flex flex-col">
                  {list.map((s) => {
                    const active = s.id === selected
                    return (
                      <li key={s.id}>
                        <Link
                          to={`/history/${s.id}`}
                          aria-current={active ? 'page' : undefined}
                          className={cn(
                            'flex items-center justify-between gap-3 rounded-(--radius) px-3 py-2.5 transition-colors hover:bg-muted',
                            active && 'bg-muted',
                          )}
                        >
                          <span className="flex flex-col gap-1">
                            <span className="num font-medium">{formatDate(s.date)}</span>
                            <span className="flex gap-1">
                              <Badge variant={s.source === 'app' ? 'primary' : 'default'}>{SOURCE_LABEL[s.source]}</Badge>
                              {s.status === 'draft' && <Badge variant="outline">draft</Badge>}
                            </span>
                          </span>
                          <span className="num text-right text-lg">
                            {formatMoney(s.totals.net_worth_base, 'RUB', { digits: 0 })}
                          </span>
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              )
            }
          </QueryState>
        </Card>
        <div className="min-w-0">
          {selected !== undefined && Number.isInteger(selected) ? (
            <SnapshotDetailView id={selected} />
          ) : (
            <Card className="text-muted-foreground">
              Select a snapshot on the left to see what it was made of.
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}
