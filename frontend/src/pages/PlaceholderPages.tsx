import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/page'
import { ModeToggle } from '@/components/layout/ThemeControls'

export function SettingsPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-(--gap)">
      <PageHeader title="Settings" />
      <Card className="flex flex-col gap-4">
        <h2 className="text-xl">Appearance</h2>
        <div className="flex flex-wrap items-end gap-6">
          <ModeToggle />
        </div>
        <p className="text-sm text-muted-foreground">Your choice is saved in this browser.</p>
      </Card>
    </div>
  )
}
