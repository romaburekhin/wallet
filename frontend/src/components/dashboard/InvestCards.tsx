// The cards of the dashboard's Invest mode: the same layout as the whole-portfolio mode, on the investment portfolio only.
import { useMemo, useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { components } from '@/api/schema'
import { useInvestByAsset } from '@/api/hooks'
import { BreakdownSections } from '@/components/BreakdownBars'
import { ChangeHeatmap } from '@/components/ChangeHeatmap'
import { ClassPeriodsTable } from '@/components/ClassPeriodsTable'
import { InvestChart, ShareChart } from '@/components/charts/charts'
import { HeroChartSwitch, PeriodToggle, UnitsToggle } from '@/components/dashboard/controls'
import { NetWorthHero } from '@/components/NetWorthHero'
import { EmptyNotice, QueryState } from '@/components/page'
import { Card, CardTitle } from '@/components/ui/card'
import { SYMBOL, type Display, type Mode } from '@/lib/dashboardDisplay'
import { investAreaSeries, investHero, type DatedAmount } from '@/lib/heroSeries'
import { withRates, type InvestHistory } from '@/lib/investAssets'
import { buildInvestHeatmap } from '@/lib/investHeatmap'
import { investShares } from '@/lib/investShare'
import { useInvestHeroChart } from '@/lib/investHeroChart'
import { MIN_SHARE_POINTS, investShareSeries, sharePlotData } from '@/lib/investShareSeries'
import { ClassWaterfall } from '@/components/ClassWaterfall'
import { ClassChangesHeader } from '@/components/dashboard/ClassChangesHeader'
import { waterfall } from '@/lib/classWaterfall'
import { useClassView } from '@/lib/classView'
import { investPeriodDates, investPeriods } from '@/lib/investPeriods'
import { TOP_ASSETS, assetBreakdown, investClassBreakdown } from '@/lib/investBreakdowns'
import type { AssetClass } from '@/lib/labels'
import { formatDate } from '@/lib/money'
import { type WeeklyPeriod } from '@/lib/weeklyChanges'

type Summary = components['schemas']['SnapshotSummary']
type InvestPoint =components['schemas']['InvestPortfolioPoint']

const NO_WEEKS: InvestHistory = { assets: [], weeks: [] }
/** The invest-by-asset query, with the weeks that have no rate in the display currency left out (never shown unconverted). */
function useRatedInvest(display: Display) {
  const query = useInvestByAsset()
  const history = useMemo(() => withRates(query.data ?? NO_WEEKS, display.hasRate), [query.data, display.hasRate])
  return { query, history }
}

const NO_WEEKS_TEXT = 'No invest-portfolio weeks yet.'

/** The hero: the invest portfolio now, its week, month and YTD changes, and a chart of its value (area) or of its share of net worth (line). */
export function InvestHero({ query, shown, display, summaries, latestDate }: { query: UseQueryResult<InvestPoint[]>; shown: DatedAmount[]; display: Display; summaries: readonly Summary[]; latestDate: string }) {
  const hero = useMemo(() => investHero(shown), [shown])
  const area = useMemo(() => investAreaSeries(shown), [shown])
  const share = useMemo(() => (hero ? investShares(query.data ?? [], summaries, [hero.date]).get(hero.date) : undefined), [hero, query.data, summaries])
  // The chart shows the whole history and the share line covers the same range. The switcher depends on all the points.
  const shareData = useMemo(() => sharePlotData(investShareSeries(query.data ?? [], summaries, 'All', latestDate)), [query.data, summaries, latestDate])
  const canShowShare = shareData.length >= MIN_SHARE_POINTS
  const [chart, setChart] = useInvestHeroChart()
  const showShare = canShowShare && chart === 'share'
  return (
    <Card>
      <QueryState query={query} what="the invest portfolio">
        {() =>
          hero ? (
            <NetWorthHero
              label="Invest portfolio"
              deltaLabel="Invest portfolio change"
              ccy={display.ccy}
              approxRateDate={display.approx[hero.date]}
              netWorth={hero.value}
              latestDate={hero.date}
              deltas={hero.deltas}
              share={share}
              action={canShowShare ? <HeroChartSwitch value={chart} onChange={setChart} /> : undefined}
              chart={showShare ? <ShareChart data={shareData} height={HERO_HEIGHT} /> : <InvestChart ccy={display.ccy} approx={display.approx} data={area} height={HERO_HEIGHT} />}
            />
          ) : (
            <>
              <CardTitle>Invest portfolio</CardTitle>
              <EmptyNotice>No invest-portfolio values yet. Flag positions as part of the invest portfolio in a check-in.</EmptyNotice>
            </>
          )
        }
      </QueryState>
    </Card>
  )
}

const HERO_HEIGHT = 200

/** The weekly changes as a grid: the invest total, then every asset by size. */
export function InvestHeatmap({ display, latestDate }: { display: Display; latestDate: string }) {
  const { query: history, history: rated } = useRatedInvest(display)
  const [mode, setMode] = useState<Mode>('percent')
  const [period, setPeriod] = useState<WeeklyPeriod>('3M')
  const heatmap = useMemo(() => buildInvestHeatmap(rated, mode, display.convert, latestDate, period), [rated, mode, display.convert, latestDate, period])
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
      <QueryState query={history} what="the invest portfolio by asset">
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

/** Value and week, month and YTD change per invest class; a class row opens its assets. */
export function InvestClassChanges({ display }: { display: Display }) {
  const { query: history, history: rated } = useRatedInvest(display)
  const rows = useMemo(() => investPeriods(rated, display.convert), [rated, display.convert])
  const { view, period, setView, setPeriod } = useClassView('invest')
  const dates = useMemo(() => investPeriodDates(rated), [rated])
  return (
    <Card className="flex flex-col gap-4">
      <ClassChangesHeader view={view} period={period} onView={setView} onPeriod={setPeriod} />
      <QueryState query={history} what="the invest portfolio by asset">
        {() => {
          if (!rows.length || !dates) return <EmptyNotice>{NO_WEEKS_TEXT}</EmptyNotice>
          return view === 'chart' ? (
            <ClassWaterfall data={waterfall(rows, period)} period={period} ccy={display.ccy} startDate={dates.baselines[period]} endDate={dates.latestDate} />
          ) : (
            <ClassPeriodsTable rows={rows} ccy={display.ccy} expandable sortId="invest" />
          )
        }}
      </QueryState>
    </Card>
  )
}

/** By asset class and By asset, for the newest position-level week. */
export function InvestBreakdowns({ display, isolated, onToggle }: { display: Display; isolated: AssetClass | null; onToggle: (key: string) => void }) {
  const { query: history, history: rated } = useRatedInvest(display)
  const [showAll, setShowAll] = useState(false)
  const byClass = useMemo(() => investClassBreakdown(rated, display.convert), [rated, display.convert])
  const byAsset = useMemo(() => assetBreakdown(rated, display.convert), [rated, display.convert])
  const approxDate = byClass && display.approx[byClass.date]
  const long = (byAsset?.items.length ?? 0) > TOP_ASSETS
  return (
    <>
      <div className="grid gap-(--gap) lg:grid-cols-2">
        <Card className="flex flex-col gap-5">
          <CardTitle>By asset class</CardTitle>
          <QueryState query={history} what="the invest portfolio by asset">
            {() => (byClass ? <BreakdownSections {...byClass} selected={isolated} onSelect={onToggle} ccy={display.ccy} totalLabel="Invest portfolio" /> : <EmptyNotice>{NO_WEEKS_TEXT}</EmptyNotice>)}
          </QueryState>
        </Card>
        <Card className="flex flex-col gap-5">
          <CardTitle>By asset</CardTitle>
          <QueryState query={history} what="the invest portfolio by asset">
            {() =>
              byAsset ? (
                <BreakdownSections
                  assets={showAll ? byAsset.items : byAsset.items.slice(0, TOP_ASSETS)}
                  liabilities={[]}
                  netWorth={byAsset.total}
                  whole={byAsset.whole}
                  ccy={display.ccy}
                  totalLabel="Invest portfolio"
                  footer={
                    long && (
                      <button type="button" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)} className="self-start text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                        {showAll ? `Show top ${TOP_ASSETS}` : `Show all ${byAsset.items.length}`}
                      </button>
                    )
                  }
                />
              ) : (
                <EmptyNotice>{NO_WEEKS_TEXT}</EmptyNotice>
              )
            }
          </QueryState>
        </Card>
      </div>
      {approxDate && <p className="text-sm text-muted-foreground">≈ The latest week is converted at the {formatDate(approxDate)} rate.</p>}
    </>
  )
}
