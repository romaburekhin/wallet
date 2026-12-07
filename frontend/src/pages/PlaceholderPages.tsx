import { Card } from '@/components/ui/card'
import { PageHeader, QueryState } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { USE_MOCKS, useCurrencies } from '@/api/hooks'
import { ModeToggle } from '@/components/layout/ThemeControls'

export function SettingsPage() {
  const currencies = useCurrencies()
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-(--gap)">
      <PageHeader title="Settings" />
      <Card className="flex flex-col gap-4">
        <h2 className="text-xl">Appearance</h2>
        <div className="flex flex-wrap items-end gap-6">
          <ModeToggle />
        </div>
        <p className="text-sm text-muted-foreground">Your choice is saved in this browser.</p>
      </Card>
      <Card className="flex flex-col gap-4">
        <h2 className="text-xl">Currencies</h2>
        <QueryState query={currencies} what="currencies">
          {(list) => (
            <ul className="divide-y divide-border">
              {list.map((c) => (
                <li key={c.code} className="flex items-center gap-3 py-(--row-pad)">
                  <span className="num w-12 font-medium">{c.code}</span>
                  <span className="flex-1">{c.name}</span>
                  {c.is_base && <Badge variant="primary">base</Badge>}
                </li>
              ))}
            </ul>
          )}
        </QueryState>
        <p className="text-sm text-muted-foreground">
          Price sources, ticker mapping and the investment-portfolio flag arrive in later phases.
          {USE_MOCKS && ' The app is currently showing demo data.'}
        </p>
      </Card>
    </div>
  )
}
