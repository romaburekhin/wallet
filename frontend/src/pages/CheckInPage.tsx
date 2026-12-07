import { useCallback, useEffect, useRef, useState } from 'react'
import { useBlocker, useNavigate, useSearchParams } from 'react-router-dom'
import { AlertTriangle, Check } from 'lucide-react'
import { draftOf, isDemoRemoval, latestFinal, useDeleteSnapshot, useFinalizeSnapshot, usePositions, useSnapshot, useSnapshots } from '@/api/hooks'
import type { components } from '@/api/schema'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, Dialog } from '@/components/ui/dialog'
import { PageHeader, QueryState } from '@/components/page'
import { DraftDate } from '@/features/checkin/DraftDate'
import { BalancesStep } from '@/features/checkin/BalancesStep'
import { BLOCKS, type BlockId } from '@/features/checkin/blocks'
import { InterestStep } from '@/features/checkin/InterestStep'
import { InterestTrendCard } from '@/features/checkin/InterestTrendCard'
import { RatesStep } from '@/features/checkin/RatesStep'
import { ReviewStep } from '@/features/checkin/ReviewStep'
import { StartWeek } from '@/features/checkin/StartWeek'
import { useBalancesEditor } from '@/features/checkin/useBalancesEditor'
import { PRICED_CLASSES } from '@/lib/labels'
import { cn } from '@/lib/utils'

type Summary = components['schemas']['SnapshotSummary']
type Item = components['schemas']['SnapshotItemRead']

const STEPS: readonly { id: 'rates' | 'interest' | 'review' | BlockId; label: string }[] = [
  { id: 'rates', label: 'Rates' },
  ...BLOCKS.map((b) => ({ id: b.id, label: b.label })),
  { id: 'interest', label: 'Interest' },
  { id: 'review', label: 'Review' },
]
type StepId = (typeof STEPS)[number]['id']

function Stepper({ current, fixIds, onSelect }: { current: StepId; fixIds: ReadonlySet<string>; onSelect: (s: StepId) => void }) {
  const at = STEPS.findIndex((s) => s.id === current)
  return (
    <ol className="flex flex-wrap gap-1" aria-label="Check-in steps">
      {STEPS.map((s, i) => (
        <li key={s.id}>
          <button
            type="button"
            onClick={() => onSelect(s.id)}
            aria-current={s.id === current ? 'step' : undefined}
            className={cn(
              'flex items-center gap-1 rounded-(--radius) px-1.5 py-2 text-sm font-medium whitespace-nowrap transition-colors',
              s.id === current ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground',
            )}
          >
            <span className={cn('grid size-5 place-items-center rounded-full text-xs', s.id === current && !fixIds.has(s.id) ? 'bg-primary-foreground/20' : 'bg-card')}>
              {fixIds.has(s.id) ? <AlertTriangle className="size-3 text-negative" aria-hidden /> : i < at ? <Check className="size-3" aria-hidden /> : i + 1}
            </span>
            {s.label}
            {fixIds.has(s.id) && (
              <>
                {' '}
                <span className="sr-only">needs fixing</span>
              </>
            )}
          </button>
        </li>
      ))}
    </ol>
  )
}

const RATES_FIRST = 'Finish the exchange rates first: some are still saving or need fixing.'

function Wizard({ draft, latestFinalDate }: { draft: Summary; latestFinalDate: string | undefined }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  // The old single "Balances" step is now the first block.
  const stepParam = params.get('step') === 'balances' ? 'cash' : params.get('step')
  const step = STEPS.find((s) => s.id === stepParam)?.id ?? 'rates'
  const blockAt = BLOCKS.findIndex((b) => b.id === step)
  const block = blockAt >= 0 ? BLOCKS[blockAt] : undefined
  useEffect(() => {
    if (params.get('step') === 'balances') setParams({ step: 'cash' }, { replace: true })
  }, [params, setParams])

  const detail = useSnapshot(draft.id)
  const previous = useSnapshot(detail.data?.previous_id ?? undefined)
  const positions = usePositions({ includeArchived: true })
  const allSnapshots = useSnapshots()

  // A reopened week is validated by the server against each row's own (historical) class; a new week against the
  // position's current class.
  const reopened = detail.data?.reopened ?? false
  const byId = new Map((positions.data ?? []).map((p) => [p.id, p]))
  const classOf = useCallback(
    (item: Item) => {
      const position = item.position_id === null ? undefined : byId.get(item.position_id)
      return reopened || !position ? item.asset_class : position.asset_class
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reopened, positions.data],
  )
  const isPriced = useCallback((item: Item) => PRICED_CLASSES.includes(classOf(item)), [classOf])

  const editor = useBalancesEditor(draft.id, detail.data?.items ?? [], classOf)
  const finalize = useFinalizeSnapshot()
  const discard = useDeleteSnapshot()
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [dateBusy, setDateBusy] = useState(false)

  // Unsaved exchange rates (typed but not saved, or rejected) also hold the user on the step.
  const [ratesBlocked, setRatesBlockedState] = useState(false)
  const [ratesProblem, setRatesProblem] = useState(false)
  const ratesBlockedRef = useRef(false)
  const setRatesBlocked = useCallback((blocked: boolean, problem = false) => {
    ratesBlockedRef.current = blocked
    setRatesBlockedState(blocked)
    setRatesProblem(problem)
  }, [])
  const ratesCommitRef = useRef<(() => void) | null>(null)
  const discardingRef = useRef(false)
  const registerCommitAll = useCallback((fn: (() => void) | null) => {
    ratesCommitRef.current = fn
  }, [])
  const [stepNotice, setStepNotice] = useState<string | null>(null)
  const go = (s: StepId) => {
    if (step === 'rates' && s !== 'rates' && ratesBlockedRef.current) {
      setStepNotice('Finish the exchange rates first: some are still saving or need fixing.')
      return
    }
    setStepNotice(null)
    setParams({ step: s }, { replace: true })
  }

  /** The block steps with edits that need fixing (invalid cells, rejected rows, a failed save), in step order. Not while it is merely saving. */
  const fixingIn = (items: Item[]) => {
    if (!editor.hasProblems) return []
    const ids = new Set([...editor.dirty, ...Object.keys(editor.errors), ...Object.keys(editor.rowErrors)].map((k) => Number(k.split(':')[0])))
    const classes = new Set(items.filter((i) => i.position_id !== null && ids.has(i.position_id)).map((i) => i.asset_class))
    return BLOCKS.filter((b) => b.classes.some((c) => classes.has(c))).map((b) => ({ id: b.id, label: b.label }))
  }

  const fixing = fixingIn(detail.data?.items ?? [])

  // A new step starts at the top, and a screen reader announces its heading.
  const previousStep = useRef(step)
  useEffect(() => {
    if (previousStep.current === step) return
    previousStep.current = step
    window.scrollTo?.(0, 0)
    document.querySelector<HTMLElement>('[data-step-heading]')?.focus()
  }, [step])

  const unsaved = editor.hasUnsaved || ratesBlocked
  // A save that is merely in progress just makes navigation wait; the dialog is for edits the user must fix.
  const problem = editor.hasProblems || ratesProblem
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname &&
      !isDemoRemoval(nextLocation.state) &&
      (editor.isUnsaved() || ratesBlockedRef.current),
  )
  // A rate typed but never left would hold navigation forever: commit it when navigation is blocked.
  const leavingForDemoRemoval = blocker.state === 'blocked' && isDemoRemoval(blocker.location.state)
  useEffect(() => {
    // Not after a confirmed discard: the draft is going away, a rate PUT would be pointless.
    if (blocker.state === 'blocked' && !discardingRef.current && !leavingForDemoRemoval) ratesCommitRef.current?.()
  }, [blocker.state, leavingForDemoRemoval])
  // Once the pending saves are done, a blocked navigation can go through on its own.
  useEffect(() => {
    if (blocker.state === 'blocked' && !editor.isUnsaved() && !ratesBlockedRef.current) blocker.proceed()
  }, [blocker, unsaved, problem, editor])

  useEffect(() => {
    if (!unsaved) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [unsaved])

  const waitingToLeave = blocker.state === 'blocked' && !problem

  return (
    <div className="flex flex-col gap-(--gap)">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <DraftDate
            date={detail.data?.date ?? draft.date}
            latestFinalDate={latestFinalDate}
            canChange={!reopened}
            onSave={async (date) => {
              // Rates typed for the old date are not carried over: they are finished first. Checked again inside the
              // queue (a field blurred by this very click has only just registered), and the rates are read-only meanwhile.
              const unfinished = () => (ratesBlockedRef.current ? RATES_FIRST : null)
              if (unfinished()) return RATES_FIRST
              setDateBusy(true)
              try {
                return await editor.changeDate(date, unfinished)
              } finally {
                setDateBusy(false)
              }
            }}
          />
          <Badge variant="outline">{reopened ? 'reopened' : 'draft'}</Badge>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setConfirmDiscard(true)}>
          Discard changes
        </Button>
      </div>
      <Stepper current={step} fixIds={new Set(fixing.map((f) => f.id))} onSelect={go} />
      {waitingToLeave && (
        <p role="status" className="text-muted-foreground">
          Saving… you will move on as soon as your edits are saved.
        </p>
      )}
      {stepNotice && (
        <p role="alert" className="text-negative">
          {stepNotice}
        </p>
      )}

      <QueryState query={detail} what="the draft">
        {(d) => {
          if (d.status !== 'draft') return <p>This snapshot is already final.</p>
          return (
            <>
              {step === 'rates' && (
                <RatesStep
                  key={d.date}
                  busy={dateBusy}
                  date={d.date}
                  previousDate={previous.data?.date}
                  usedCurrencies={positions.data ? [...new Set(positions.data.filter((p) => p.is_active).map((p) => p.ccy))] : undefined}
                  onNext={() => go('cash')}
                  onBlockedChange={setRatesBlocked}
                  registerCommitAll={registerCommitAll}
                />
              )}
              {block && (
                <BalancesStep
                  block={block}
                  fixSteps={fixing}
                  onGoStep={(id) => go(id as StepId)}
                  nextLabel={BLOCKS[blockAt + 1] ? `Next: ${BLOCKS[blockAt + 1].title}` : 'Next: Interest received'}
                  draft={d}
                  previous={previous.data}
                  positions={positions.data}
                  isPriced={isPriced}
                  editor={editor}
                  onBack={() => go(blockAt === 0 ? 'rates' : BLOCKS[blockAt - 1].id)}
                  onNext={() => go(BLOCKS[blockAt + 1]?.id ?? 'interest')}
                />
              )}
              {step === 'interest' && <InterestStep key={d.date} date={d.date} onBack={() => go(BLOCKS[BLOCKS.length - 1].id)} onNext={() => go('review')} />}
              {step === 'review' && (
                <ReviewStep
                  interest={<InterestTrendCard date={d.date} />}
                  draft={d}
                  previous={previous.data}
                  history={allSnapshots.data}
                  positions={positions.data}
                  blocker={editor.hasUnsaved ? (editor.hasProblems ? 'Some balances are still saving or could not be saved.' : 'Some balances are still saving.') : null}
                  fixSteps={fixing}
                  onGoStep={(id) => go(id as StepId)}
                  finalizing={finalize.isPending}
                  error={finalize.isError ? finalize.error.message : null}
                  onBack={() => go('interest')}
                  // mutateAsync: the draft disappears from the list on success, which unmounts this page before per-call callbacks run.
                  onFinalize={() => void finalize.mutateAsync(d.id).then(() => navigate(`/history/${d.id}`), () => undefined)}
                />
              )}
            </>
          )
        }}
      </QueryState>

      <ConfirmDialog
        open={confirmDiscard}
        title="Discard changes?"
        description="A new week is deleted. A reopened week goes back to how it was when it was last finalized."
        confirmLabel="Discard changes"
        destructive
        pending={discard.isPending}
        error={discard.isError ? discard.error.message : null}
        onClose={() => {
          setConfirmDiscard(false)
          discard.reset()
        }}
        // Queued edits are dropped and the request in flight finishes first. mutateAsync because the draft unmounts this page.
        onConfirm={() => {
          setRatesBlocked(false)
          discardingRef.current = true
          void editor.discard(() => discard.mutateAsync(draft.id)).then(
            () => navigate('/history'),
            () => {
              discardingRef.current = false
            },
          )
        }}
      />

      <Dialog
        open={blocker.state === 'blocked' && problem}
        title="Leave with unsaved changes?"
        description="Edits that could not be saved will be lost."
        onClose={() => blocker.state === 'blocked' && blocker.reset()}
        footer={
          <>
            <Button data-autofocus onClick={() => blocker.state === 'blocked' && blocker.reset()}>
              Stay and fix
            </Button>
            <Button variant="outline" onClick={() => blocker.state === 'blocked' && blocker.proceed()}>
              Leave and lose edits
            </Button>
          </>
        }
      />
    </div>
  )
}

export function CheckInPage() {
  const snapshots = useSnapshots()
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-(--gap)">
      <PageHeader title="Weekly check-in" subtitle="Update rates and balances, review, then finalize the week." />
      <QueryState query={snapshots} what="snapshots">
        {(list) => {
          const draft = draftOf(list)
          return draft ? <Wizard key={draft.id} draft={draft} latestFinalDate={latestFinal(list)?.date} /> : <StartWeek latestFinalDate={latestFinal(list)?.date} />
        }}
      </QueryState>
    </div>
  )
}
