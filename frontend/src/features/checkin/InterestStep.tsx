import { useInterestSummary } from '@/api/hooks'
import { InterestMonthEntries } from '@/components/plan/InterestMonthDialog'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { monthTitle } from '@/lib/interest'

/**
 * Check-in step: the interest, coupons and dividends received in the month of the check-in date, the same entries as in
 * the Plan page's month dialog. The month total comes from the interest summary (the server's sum).
 */
export function InterestStep({ date, onBack, onNext }: { date: string; onBack: () => void; onNext: () => void }) {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const summary = useInterestSummary(year)
  const total = summary.data?.month_totals[month - 1] ?? null
  return (
    <div className="flex flex-col gap-(--gap)">
      <Card className="flex flex-col gap-4">
        <h2 tabIndex={-1} data-step-heading className="text-2xl focus:outline-none">
          {monthTitle(year, month)}: interest received
        </h2>
        <InterestMonthEntries year={year} month={month} total={total} />
      </Card>
      <div className="flex justify-between gap-3">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onNext}>Continue to review</Button>
      </div>
    </div>
  )
}
