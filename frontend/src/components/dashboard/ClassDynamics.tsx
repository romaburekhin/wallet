import { useMemo, useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { components } from '@/api/schema'
import { useAssetClassHistory, useInvestClassHistory } from '@/api/hooks'
import { ClassHistoryChart, ClassLegend } from '@/components/charts/charts'
import { UnitsToggle, WholePortfolioButton } from '@/components/dashboard/controls'
import { Card, CardTitle } from '@/components/ui/card'
import { EmptyNotice, QueryState } from '@/components/page'
import { SYMBOL, type Display, type Mode } from '@/lib/dashboardDisplay'
import { classRows, classesByLatestValue, classesInUse, hasNegativeAssetClass, shareClassesInUse, shareRows } from '@/lib/history'
import type { AssetClass } from '@/lib/labels'

type Point = components['schemas']['AssetClassHistoryPoint']

interface Props {
  isolated: AssetClass | null
  onToggle: (key: string) => void
  onShowAll: () => void
  display: Display
}

/** Stacked history by asset class with the percent view and the isolate legend, for any per-class history. */
function Dynamics({ history, emptyText, isolated, onToggle, onShowAll, display }: Props & { history: UseQueryResult<Point[]>; emptyText: string }) {
  const [mode, setMode] = useState<Mode>('percent')
  const amountRows = useMemo(() => classRows(history.data ?? [], display.convert), [history.data, display.convert])
  const percentRows = useMemo(() => shareRows(history.data ?? []), [history.data])
  // Largest class of the latest week first: the bottom layer of the stack, and the first legend item.
  const order = useMemo(() => classesByLatestValue(history.data ?? []), [history.data])
  const amountClasses = useMemo(() => classesInUse(amountRows, order), [amountRows, order])
  const percentClasses = useMemo(() => shareClassesInUse(percentRows, order), [percentRows, order])
  const percent = mode === 'percent'
  const negativeClass = useMemo(() => hasNegativeAssetClass(history.data ?? []), [history.data])
  const rows = percent ? percentRows : amountRows
  const classes = percent ? percentClasses : amountClasses
  // Liabilities have no share of assets: leaving the isolated view of them goes back to the full chart.
  const shownIsolated = percent && isolated === 'liability' ? null : isolated
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>Dynamics by asset class</CardTitle>
        <div className="flex items-center gap-3">
          <WholePortfolioButton onClick={onShowAll} disabled={!isolated} />
          <UnitsToggle
            group="Chart units"
            mode={mode}
            onChange={setMode}
            symbol={SYMBOL[display.ccy]}
            amountLabel={display.ccy === 'RUB' ? 'Show in rubles' : `Show in ${display.ccy}`}
            percentLabel="Show as percent of assets"
          />
        </div>
      </div>
      <QueryState query={history} what="the history by asset class">
        {() =>
          rows.length ? (
            <>
              <ClassLegend classes={classes} isolated={shownIsolated} onToggle={onToggle} />
              <ClassHistoryChart order={order} rows={rows} isolated={shownIsolated} mode={mode} ccy={display.ccy} approx={display.approx} />
              {percent && negativeClass && <p className="text-sm text-muted-foreground">A class below zero is left out of the percent view.</p>}
            </>
          ) : (
            <EmptyNotice>{emptyText}</EmptyNotice>
          )
        }
      </QueryState>
    </Card>
  )
}

/** The whole portfolio: the per-class history of every final week. */
export function ClassDynamics(props: Props) {
  return <Dynamics history={useAssetClassHistory()} emptyText="No finalized weeks yet." {...props} />
}

/** The investment portfolio: the per-class sums of the position-level weeks. */
export function InvestClassDynamics(props: Props) {
  return <Dynamics history={useInvestClassHistory(props.display.hasRate)} emptyText="No invest-portfolio weeks yet." {...props} />
}
