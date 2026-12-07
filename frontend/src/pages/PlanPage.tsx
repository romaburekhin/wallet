import { useState } from 'react'
import { Plus } from 'lucide-react'
import { latestFinal, usePlanVsActual, usePlans, usePutPlan, useSavePlanMonth, useSnapshots } from '@/api/hooks'
import type { components } from '@/api/schema'
import { PlanChartCard } from '@/components/charts/PlanChart'
import { InterestMonthDialog } from '@/components/plan/InterestMonthDialog'
import { InterestSummaryCard } from '@/components/plan/InterestSummaryCard'
import { PlanParamsForm } from '@/components/plan/PlanParamsForm'
import { PlanTable } from '@/components/plan/PlanTable'
import { EmptyNotice, PageHeader, QueryState } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Card, CardTitle } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import { Field, TextInput } from '@/components/ui/fields'
import { defaultPlanYear, planToForm, type PlanRead } from '@/lib/plan'

type Data = components['schemas']['PlanVsActual']

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Unknown error')

function YearSwitch({ years, value, onChange, onAdd }: { years: number[]; value: number; onChange: (y: number) => void; onAdd: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div role="group" aria-label="Plan year" className="flex rounded-(--radius) bg-muted p-0.5 text-sm">
        {years.map((y) => (
          <button
            key={y}
            type="button"
            aria-pressed={value === y}
            onClick={() => onChange(y)}
            className={`num min-w-16 rounded-[calc(var(--radius)-2px)] px-3 py-1 font-medium transition-colors ${value === y ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {y}
          </button>
        ))}
      </div>
      <Button variant="outline" size="sm" onClick={onAdd}>
        <Plus className="size-4" aria-hidden />
        Add plan
      </Button>
    </div>
  )
}

function AddPlanDialog({ plans, onClose, onCreated }: { plans: PlanRead[]; onClose: () => void; onCreated: (year: number) => void }) {
  const newest = plans[plans.length - 1]
  const [year, setYear] = useState(String(newest ? newest.year + 1 : new Date().getFullYear()))
  const put = usePutPlan()
  const initial = newest ? { ...planToForm(newest), start: '' } : { start: '', ratePercent: '15', taxPercent: '0', contribution: '' }
  const parsedYear = /^\d{4}$/.test(year.trim()) ? Number(year) : null
  const yearProblem = () =>
    parsedYear === null || parsedYear < 2000 || parsedYear > 2100
      ? 'Enter a year between 2000 and 2100.'
      : plans.some((p) => p.year === parsedYear)
        ? `A plan for ${parsedYear} already exists.`
        : null
  return (
    <Dialog open title="Add plan" onClose={onClose} className="max-w-xl">
      <PlanParamsForm
        initial={initial}
        submitLabel="Create plan"
        saving={put.isPending}
        serverError={put.isError ? messageOf(put.error) : null}
        validateExtra={yearProblem}
        resetKey={year}
        leading={
          <Field label="Year">
            {(a) => <TextInput {...a} inputMode="numeric" className="num" value={year} onChange={(e) => setYear(e.target.value)} />}
          </Field>
        }
        onSubmit={(body) =>
          put.mutate({ year: parsedYear!, body }, { onSuccess: () => onCreated(parsedYear!) })
        }
      />
    </Dialog>
  )
}

function YearView({ year }: { year: number }) {
  const query = usePlanVsActual(year)
  return (
    <QueryState query={query} what={`the ${year} plan`}>
      {(data) => <Loaded year={year} data={data} />}
    </QueryState>
  )
}

function Loaded({ year, data }: { year: number; data: Data }) {
  const put = usePutPlan()
  const save = useSavePlanMonth(year)
  const initial = planToForm(data.plan)
  const [interestMonth, setInterestMonth] = useState<number | null>(null)
  return (
    <>
      <Card className="flex flex-col gap-4">
        <CardTitle>Plan parameters</CardTitle>
        <PlanParamsForm
          key={JSON.stringify(initial)}
          initial={initial}
          submitLabel="Save parameters"
          requireChange
          saving={put.isPending}
          serverError={put.isError ? `Could not save the parameters. ${messageOf(put.error)}` : null}
          onSubmit={(body) => put.mutate({ year, body })}
        />
      </Card>
      <PlanChartCard rows={data.months} />
      <Card className="flex flex-col gap-4">
        <CardTitle>Portfolio dynamics</CardTitle>
        <PlanTable
          year={year}
          rows={data.months}
          plan={data.plan}
          latestFactMonth={data.latest_fact_month}
          totals={{ contributions: data.total_contributions, planInterest: data.total_plan_interest, interestFact: data.total_interest_fact }}
          onSave={(month, patch) => save.mutateAsync({ month, patch })}
          onOpenInterest={setInterestMonth}
        />
      </Card>
      <InterestSummaryCard year={year} onOpenMonth={setInterestMonth} />
      {interestMonth !== null && (
        <InterestMonthDialog
          year={year}
          month={interestMonth}
          total={data.months.find((m) => m.month === interestMonth)?.interest_fact ?? null}
          onClose={() => setInterestMonth(null)}
        />
      )}
    </>
  )
}

function PlanBody({ plans, latestFinalDate }: { plans: PlanRead[]; latestFinalDate: string | undefined }) {
  const [picked, setPicked] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const years = plans.map((p) => p.year)
  const year = picked !== null && years.includes(picked) ? picked : defaultPlanYear(plans, latestFinalDate)
  return (
    <>
      {year === undefined ? (
        <>
          <EmptyNotice>No plans yet. Add the first one to see it against your portfolio.</EmptyNotice>
          <div>
            <Button onClick={() => setAdding(true)}>
              <Plus className="size-4" aria-hidden />
              Add plan
            </Button>
          </div>
        </>
      ) : (
        <>
          <YearSwitch years={years} value={year} onChange={setPicked} onAdd={() => setAdding(true)} />
          <YearView key={year} year={year} />
        </>
      )}
      {adding && (
        <AddPlanDialog
          plans={plans}
          onClose={() => setAdding(false)}
          onCreated={(y) => {
            setPicked(y)
            setAdding(false)
          }}
        />
      )}
    </>
  )
}

export function PlanPage() {
  const plans = usePlans()
  const snapshots = useSnapshots()
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-(--gap)">
      <PageHeader title="Plan vs actual" />
      <QueryState query={plans} what="the plans">
        {(list) =>
          // The default year needs the snapshots; if they cannot load, the newest plan is opened instead.
          snapshots.isPending ? (
            <p className="text-muted-foreground">Loading…</p>
          ) : (
            <PlanBody plans={list} latestFinalDate={latestFinal(snapshots.data ?? [])?.date} />
          )
        }
      </QueryState>
    </div>
  )
}
