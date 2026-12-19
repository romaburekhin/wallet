import { ClassPeriodSwitch, ClassViewSwitch } from '@/components/dashboard/controls'
import { CardTitle } from '@/components/ui/card'
import type { PeriodKey } from '@/lib/classPeriods'
import type { ClassView } from '@/lib/classView'

/** The title of a Changes by asset class card with its Table / Chart switch, and the period switch while the chart shows. */
export function ClassChangesHeader({ view, period, onView, onPeriod }: { view: ClassView; period: PeriodKey; onView: (v: ClassView) => void; onPeriod: (p: PeriodKey) => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <CardTitle>Changes by asset class</CardTitle>
      <div className="flex items-center gap-3">
        {view === 'chart' && <ClassPeriodSwitch value={period} onChange={onPeriod} />}
        <ClassViewSwitch value={view} onChange={onView} />
      </div>
    </div>
  )
}
