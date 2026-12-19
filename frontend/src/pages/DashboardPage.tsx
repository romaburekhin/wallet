import { useMemo, useState } from 'react'
import { useAssetClassHistory, useFxSeries, useInvestByAsset, useInvestHistory, useSnapshot, useSnapshots } from '@/api/hooks'
import type { components } from '@/api/schema'
import { BreakdownSections } from '@/components/BreakdownBars'
import { NetWorthChart } from '@/components/charts/charts'
import { ClassDynamics, InvestClassDynamics } from '@/components/dashboard/ClassDynamics'
import { CurrencySwitch, PeriodToggle, ScopeSwitch, UnitsToggle } from '@/components/dashboard/controls'
import { InvestBreakdowns, InvestClassChanges, InvestHeatmap, InvestHero } from '@/components/dashboard/InvestCards'
import { NetWorthHero, type Delta } from '@/components/NetWorthHero'
import { Card, CardTitle } from '@/components/ui/card'
import { EmptyNotice, PageHeader, QueryState } from '@/components/page'
import { ChangeHeatmap } from '@/components/ChangeHeatmap'
import { buildHeatmap } from '@/lib/changeHeatmap'
import { ClassPeriodsTable } from '@/components/ClassPeriodsTable'
import { ClassWaterfall } from '@/components/ClassWaterfall'
import { ClassChangesHeader } from '@/components/dashboard/ClassChangesHeader'
import { classPeriods, periodBaselines } from '@/lib/classPeriods'
import { waterfall } from '@/lib/classWaterfall'
import { useClassView } from '@/lib/classView'
import { classBreakdown, currencyBreakdown } from '@/lib/breakdowns'
import { SYMBOL, RUB_DISPLAY, type Display, type Mode } from '@/lib/dashboardDisplay'
import { useDashboardScope } from '@/lib/dashboardScope'
import { convertAt, coversDates, rateByDate, useDisplayCurrency } from '@/lib/displayCurrency'
import { classRows, classesByLatestValue, classesInUse, toggleIsolated } from '@/lib/history'
import { ASSET_CLASS_LABEL, type AssetClass } from '@/lib/labels'
import { formatDate } from '@/lib/money'
import { investInDisplay, mergeHeroSeries } from '@/lib/heroSeries'
import { periodBaseline } from '@/lib/periods'
import { type WeeklyPeriod, classWeeks, netWorthWeeks, type Series } from '@/lib/weeklyChanges'

type Summary = components['schemas']['SnapshotSummary']

/**
 * The chosen currency, or RUB with a notice while the rates are loading, failed, or do not cover every week shown (the
 * final weeks, the weeks of the class history and `extraDates`, the weeks of the Invest cards). Each week uses the rate of its own date; the series is joined to
 * weeks by date. The conversion is only handed out when every week has a rate, so it cannot throw while rendering.
 */
function useDisplay(finalDates: string[], extraDates: readonly string[] = []) {
  const [choice, setChoice] = useDisplayCurrency()
  const series = useFxSeries(choice)
  const history = useAssetClassHistory()
  const rates = useMemo(() => rateByDate(series.data ?? []), [series.data])
  const dateKey = [...finalDates, ...(history.data ?? []).map((p) => p.date), ...extraDates].join(',')
  const covered = useMemo(() => coversDates(rates, dateKey.split(',').filter(Boolean)), [rates, dateKey])
  const display = useMemo<Display>(() => {
    if (choice === 'RUB' || !series.data || series.isError || !covered) return RUB_DISPLAY
    const approx: Record<string, string> = {}
    for (const [d, w] of rates) if (w.approximate) approx[d] = w.rateDate
    return {
      ccy: choice,
      convert: (v, d) => {
        const week = rates.get(d)
        // Never hand back a base-currency value as if it were converted: callers filter by `hasRate` first.
        if (!week) throw new Error(`No ${choice} rate for ${d}`)
        return convertAt(v, week)
      },
      hasRate: (d) => rates.has(d),
      approx,
    }
  }, [choice, series.data, series.isError, covered, rates])
  const notice =
    choice === 'RUB'
      ? null
      : series.isError
        ? `Could not load ${choice} rates, so amounts are shown in RUB.`
        : !series.data
          ? `Loading ${choice} rates. Amounts are shown in RUB for now.`
          : !covered
            ? `There are no ${choice} rates for these weeks, so amounts are shown in RUB.`
            : null
  return { choice, setChoice, display, notice }
}

const SERIES_LABEL = (key: Series) => (key === 'net' ? 'Net worth' : ASSET_CLASS_LABEL[key])
/**
 * The same weekly changes as a grid: every series is a row, every week a column. No series picking; the period and units
 * are this card's own state.
 */
function WeeklyHeatmap({ list, display }: { list: Summary[]; display: Display }) {
  const history = useAssetClassHistory()
  const [mode, setMode] = useState<Mode>('percent')
  const [period, setPeriod] = useState<WeeklyPeriod>('3M')
  const latestDate = useMemo(() => list.reduce((best, s) => (s.date > best ? s.date : best), ''), [list])
  const heatmap = useMemo(() => {
    const points = history.data ?? []
    const keys: Series[] = ['net', ...classesInUse(classRows(points), classesByLatestValue(points))]
    const net = netWorthWeeks(list)
    return buildHeatmap(
      keys.map((key) => ({ key, label: SERIES_LABEL(key), cls: key === 'net' ? undefined : key, weeks: key === 'net' ? net : classWeeks(points, list, key) })),
      mode,
      display.convert,
      latestDate,
      period,
    )
  }, [history.data, list, mode, display.convert, latestDate, period])
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>Weekly change heatmap</CardTitle>
        <div className="flex items-center gap-3">
          <PeriodToggle value={period} onChange={setPeriod} group="Heatmap period" />
          <UnitsToggle
            group="Heatmap units"
            mode={mode}
            onChange={setMode}
            symbol={SYMBOL[display.ccy]}
            amountLabel={display.ccy === 'RUB' ? 'Show heatmap in rubles' : `Show heatmap in ${display.ccy}`}
            percentLabel="Show heatmap as percent"
          />
        </div>
      </div>
      <QueryState query={history} what="the history by asset class">
        {() =>
          heatmap.dates.length ? (
            <ChangeHeatmap heatmap={heatmap} mode={mode} ccy={display.ccy} approx={display.approx} showText={period === '3M'} label="Weekly change by series and week" />
          ) : (
            <EmptyNotice>Not enough finalized weeks to compare.</EmptyNotice>
          )
        }
      </QueryState>
    </Card>
  )
}

/** Value and the week, month and year-to-date change of every asset class; a class row isolates it on the page. */
function ClassChanges({ finals, isolated, onToggle, display }: { finals: Summary[]; isolated: AssetClass | null; onToggle: (key: string) => void; display: Display }) {
  const history = useAssetClassHistory()
  const periods = useMemo(() => classPeriods(history.data ?? [], finals, display.convert), [history.data, finals, display.convert])
  const { view, period, setView, setPeriod } = useClassView('net-worth')
  const latest = finals[0]
  const startDate = latest ? periodBaselines(finals, latest.date, finals[1]?.date)[period] : undefined
  return (
    <Card className="flex flex-col gap-4">
      <ClassChangesHeader view={view} period={period} onView={setView} onPeriod={setPeriod} />
      <QueryState query={history} what="the history by asset class">
        {() =>
          view === 'chart' ? (
            <ClassWaterfall data={waterfall(periods.rows, period)} period={period} ccy={display.ccy} startDate={startDate} endDate={latest?.date ?? ''} />
          ) : (
            <ClassPeriodsTable rows={periods.rows} ccy={display.ccy} selected={isolated} onSelect={onToggle} sortId="net-worth" />
          )
        }
      </QueryState>
    </Card>
  )
}

function Breakdowns({ snapshot, isolated, onToggle, display }: { snapshot: Summary; isolated: AssetClass | null; onToggle: (key: string) => void; display: Display }) {
  const detail = useSnapshot(snapshot.id)
  const convert = (v: string) => display.convert(v, snapshot.date)
  const approxDate = display.approx[snapshot.date]
  return (
    <>
    <div className="grid gap-(--gap) lg:grid-cols-2">
      <Card className="flex flex-col gap-5">
        <CardTitle>By asset class</CardTitle>
        <QueryState query={detail} what="the breakdown">
          {(d) => (d.items.length ? <BreakdownSections {...classBreakdown(d, convert)} selected={isolated} onSelect={onToggle} ccy={display.ccy} /> : <EmptyNotice>This snapshot has no items.</EmptyNotice>)}
        </QueryState>
      </Card>
      <Card className="flex flex-col gap-5">
        <CardTitle>By currency</CardTitle>
        <QueryState query={detail} what="the breakdown">
          {(d) => (d.items.length ? <BreakdownSections {...currencyBreakdown(d, convert)} ccy={display.ccy} inline /> : <EmptyNotice>This snapshot has no items.</EmptyNotice>)}
        </QueryState>
      </Card>
    </div>
    {approxDate && (
      <p className="text-sm text-muted-foreground">≈ The latest week is converted at the {formatDate(approxDate)} rate.</p>
    )}
    </>
  )
}

function Loaded({ list }: { list: Summary[] }) {
  const latest = list.filter((s) => s.status === 'final').reduce<Summary | undefined>((best, s) => (!best || s.date > best.date ? s : best), undefined)
  if (!latest) {
    return (
      <EmptyNotice>
        No finalized weeks yet. Start a weekly check-in and your net worth will show up here.
      </EmptyNotice>
    )
  }
  return <Dashboard list={list} latest={latest} />
}

type Scope = ReturnType<typeof useDashboardScope>[0]

interface BodyProps {
  list: Summary[]
  latest: Summary
  scope: Scope
  onScope: (s: Scope) => void
  isolated: AssetClass | null
  setIsolated: (c: AssetClass | null) => void
  /** Dates the Invest cards show, so the currency check covers them too. */
  extraDates: readonly string[]
}

function Dashboard({ list, latest }: { list: Summary[]; latest: Summary }) {
  const [isolated, setIsolated] = useState<AssetClass | null>(null)
  const [scope, setScope] = useDashboardScope()
  // A class isolated in one scope may not exist in the other.
  const onScope = (next: Scope) => {
    setIsolated(null)
    setScope(next)
  }
  const props = { list, latest, scope, onScope, isolated, setIsolated }
  return scope === 'invest' ? <InvestDashboard {...props} /> : <DashboardBody {...props} extraDates={NO_DATES} />
}

const NO_DATES: readonly string[] = []

/** Loads the invest-by-asset weeks first, so the currency conversion is checked against their dates too. */
function InvestDashboard(props: Omit<BodyProps, 'extraDates'>) {
  const byAsset = useInvestByAsset()
  const dates = useMemo(() => (byAsset.data?.weeks ?? []).map((w) => w.date), [byAsset.data])
  return <DashboardBody {...props} extraDates={dates} />
}

function DashboardBody({ list, latest, scope, onScope, isolated, setIsolated, extraDates }: BodyProps) {
  const toggle = (key: string) => setIsolated(toggleIsolated(isolated, key))
  // Newest first, whatever order the API used: the hero's week, month and YTD baselines rely on it.
  const finals = useMemo(() => list.filter((s) => s.status === 'final').sort((a, b) => b.date.localeCompare(a.date)), [list])
  const { choice, setChoice, display, notice } = useDisplay(finals.map((s) => s.date), extraDates)
  // Each week is converted at its own date's rate; a delta is then the difference of the two converted values.
  const at = (s: Summary, value: string) => display.convert(value, s.date)
  const week = finals[1]
  const month = periodBaseline(finals, latest.date, 'month')
  const ytd = periodBaseline(finals, latest.date, 'ytd')
  // Net worth and the investment portfolio on one axis; a point is converted at its own date's rate. A failed or slow
  // invest query just leaves the second line out.
  const invest = useInvestHistory()
  const investSeries = useMemo(() => investInDisplay(invest.data ?? [], display.convert, display.hasRate, latest.date), [invest.data, display, latest.date])
  const heroData = useMemo(
    () => mergeHeroSeries(finals.map((s) => ({ date: s.date, value: display.convert(s.totals.net_worth_base, s.date) })), investSeries.shown),
    [finals, investSeries, display],
  )
  const missing = investSeries.missing
  const deltas: Delta[] = []
  if (week) deltas.push({ label: 'Week', previous: at(week, week.totals.net_worth_base), date: week.date })
  if (month) deltas.push({ label: 'Month', previous: at(month, month.totals.net_worth_base), date: month.date })
  if (ytd) deltas.push({ label: 'YTD', previous: at(ytd, ytd.totals.net_worth_base), date: ytd.date })
  return (
    <>
      <div className="-mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground">As of {formatDate(latest.date)}</p>
        <div className="flex flex-wrap items-center gap-3">
          <ScopeSwitch value={scope} onChange={onScope} />
          <CurrencySwitch value={choice} onChange={setChoice} />
        </div>
      </div>
      {missing > 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {missing === 1 ? '1 invest-portfolio point has' : `${missing} invest-portfolio points have`} no {display.ccy} rate and {missing === 1 ? 'is' : 'are'} not shown.
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {scope === 'invest' ? (
        <>
          <InvestHero query={invest} shown={investSeries.shown} display={display} summaries={finals} latestDate={latest.date} />
          <InvestClassChanges display={display} />
          <InvestHeatmap display={display} latestDate={latest.date} />
          <InvestClassDynamics isolated={isolated} onToggle={toggle} onShowAll={() => setIsolated(null)} display={display} />
          <InvestBreakdowns display={display} isolated={isolated} onToggle={toggle} />
        </>
      ) : (
        <>
        <Card>
          <NetWorthHero
            ccy={display.ccy}
            approxRateDate={display.approx[latest.date]}
            netWorth={at(latest, latest.totals.net_worth_base)}
            latestDate={latest.date}
            deltas={deltas}
            chart={<NetWorthChart ccy={display.ccy} approx={display.approx} data={heroData} />}
          />
        </Card>
        <ClassChanges finals={finals} isolated={isolated} onToggle={toggle} display={display} />
        <WeeklyHeatmap list={finals} display={display} />
        <ClassDynamics isolated={isolated} onToggle={toggle} onShowAll={() => setIsolated(null)} display={display} />
        <Breakdowns snapshot={latest} isolated={isolated} onToggle={toggle} display={display} />
        </>
      )}
    </>
  )
}

export function DashboardPage() {
  const snapshots = useSnapshots()
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-(--gap)">
      <PageHeader title="Dashboard" />
      <QueryState query={snapshots} what="snapshots">
        {(list) => <Loaded list={list} />}
      </QueryState>
    </div>
  )
}
