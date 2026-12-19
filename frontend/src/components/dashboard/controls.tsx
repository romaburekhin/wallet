import { DASHBOARD_SCOPES, SCOPE_LABEL, type DashboardScope } from '@/lib/dashboardScope'
import type { Mode } from '@/lib/dashboardDisplay'
import { HERO_CHARTS, HERO_CHART_ARIA, HERO_CHART_LABEL, type HeroChart } from '@/lib/investHeroChart'
import { DISPLAY_CURRENCIES, type DisplayCcy } from '@/lib/displayCurrency'
import { PERIOD_KEYS, type PeriodKey } from '@/lib/classPeriods'
import { PERIOD_LABEL as CLASS_PERIOD_LABEL } from '@/lib/classWaterfall'
import { CLASS_VIEWS, type ClassView } from '@/lib/classView'
import { PERIOD_MONTHS, type WeeklyPeriod } from '@/lib/weeklyChanges'

const GROUP = 'flex rounded-[20px] bg-muted p-[3px] text-xs'
const BUTTON = 'rounded-md border px-2.5 py-1 leading-[14px] transition-colors duration-200'
const on = (active: boolean) => (active ? 'border-(--pill-border) bg-pill-active text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')

export function CurrencySwitch({ value, onChange }: { value: DisplayCcy; onChange: (c: DisplayCcy) => void }) {
  return (
    <div role="group" aria-label="Display currency" className={GROUP}>
      {DISPLAY_CURRENCIES.map((c) => (
        <button key={c} type="button" aria-pressed={value === c} onClick={() => onChange(c)} className={`num min-w-9 ${BUTTON} ${on(value === c)}`}>
          {c}
        </button>
      ))}
    </div>
  )
}

/** All portfolio / Invest portfolio: what every card of the dashboard shows. */
export function ScopeSwitch({ value, onChange }: { value: DashboardScope; onChange: (s: DashboardScope) => void }) {
  return (
    <div role="group" aria-label="Portfolio scope" className={GROUP}>
      {DASHBOARD_SCOPES.map((s) => (
        <button key={s} type="button" aria-pressed={value === s} onClick={() => onChange(s)} className={`${BUTTON} ${on(value === s)}`}>
          {SCOPE_LABEL[s]}
        </button>
      ))}
    </div>
  )
}

/** The currency / percent switch shared by the chart cards. */
export function UnitsToggle({ group, mode, onChange, symbol, amountLabel, percentLabel }: { group: string; mode: Mode; onChange: (m: Mode) => void; symbol: string; amountLabel: string; percentLabel: string }) {
  return (
    <div role="group" aria-label={group} className={GROUP}>
      {([['amount', symbol, amountLabel], ['percent', '%', percentLabel]] as const).map(([m, text, aria]) => (
        <button key={m} type="button" aria-pressed={mode === m} aria-label={aria} onClick={() => onChange(m)} className={`num min-w-8 ${BUTTON} ${on(mode === m)}`}>
          {text}
        </button>
      ))}
    </div>
  )
}

const PERIOD_LABEL: Record<WeeklyPeriod, string> = { '3M': 'Last 3 months', '6M': 'Last 6 months', '1Y': 'Last year', All: 'All weeks' }

/** The period switch of the Weekly change card, styled like the units switch. */
export function PeriodToggle({ value, onChange, group = 'Weekly change period' }: { value: WeeklyPeriod; onChange: (p: WeeklyPeriod) => void; group?: string }) {
  return (
    <div role="group" aria-label={group} className={GROUP}>
      {(Object.keys(PERIOD_MONTHS) as WeeklyPeriod[]).map((p) => (
        <button key={p} type="button" aria-pressed={value === p} aria-label={PERIOD_LABEL[p]} onClick={() => onChange(p)} className={`num min-w-8 ${BUTTON} ${on(value === p)}`}>
          {p}
        </button>
      ))}
    </div>
  )
}

/** Invest hero: the portfolio value chart or the share of net worth chart. */
export function HeroChartSwitch({ value, onChange }: { value: HeroChart; onChange: (c: HeroChart) => void }) {
  return (
    <div role="group" aria-label="Invest chart" className={GROUP}>
      {HERO_CHARTS.map((c) => (
        <button key={c} type="button" aria-pressed={value === c} aria-label={HERO_CHART_ARIA[c]} onClick={() => onChange(c)} className={`${BUTTON} ${on(value === c)}`}>
          {HERO_CHART_LABEL[c]}
        </button>
      ))}
    </div>
  )
}

const VIEW_LABEL: Record<ClassView, string> = { table: 'Table', chart: 'Chart' }

/** Table or Chart on the Changes by asset class cards. */
export function ClassViewSwitch({ value, onChange }: { value: ClassView; onChange: (v: ClassView) => void }) {
  return (
    <div role="group" aria-label="Changes view" className={GROUP}>
      {CLASS_VIEWS.map((v) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={`${BUTTON} ${on(value === v)}`}>
          {VIEW_LABEL[v]}
        </button>
      ))}
    </div>
  )
}

/** The period of the Changes by asset class chart. */
export function ClassPeriodSwitch({ value, onChange }: { value: PeriodKey; onChange: (p: PeriodKey) => void }) {
  return (
    <div role="group" aria-label="Chart period" className={GROUP}>
      {PERIOD_KEYS.map((p) => (
        <button key={p} type="button" aria-pressed={value === p} onClick={() => onChange(p)} className={`num min-w-8 ${BUTTON} ${on(value === p)}`}>
          {CLASS_PERIOD_LABEL[p]}
        </button>
      ))}
    </div>
  )
}

/** Text button in a chart card header that goes back to the whole portfolio. */
export function WholePortfolioButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-disabled={disabled}
      className="text-sm text-muted-foreground underline-offset-4 enabled:hover:text-foreground enabled:hover:underline disabled:cursor-default disabled:opacity-40"
    >
      Whole portfolio
    </button>
  )
}
