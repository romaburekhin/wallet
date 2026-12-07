import { Monitor, Moon, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTheme, type ModePref } from '@/theme/theme'

const MODES: { id: ModePref; label: string; Icon: typeof Sun }[] = [
  { id: 'light', label: 'Light theme', Icon: Sun },
  { id: 'system', label: 'Follow system', Icon: Monitor },
  { id: 'dark', label: 'Dark theme', Icon: Moon },
]

export function ModeToggle({ className }: { className?: string }) {
  const { modePref, setModePref } = useTheme()
  return (
    <div role="radiogroup" aria-label="Theme" className={cn('inline-flex rounded-(--radius) bg-muted p-1', className)}>
      {MODES.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={modePref === id}
          aria-label={label}
          title={label}
          onClick={() => setModePref(id)}
          className={cn(
            'grid size-8 place-items-center rounded-[calc(var(--radius)*0.7)] text-muted-foreground transition-colors',
            modePref === id && 'bg-card text-foreground shadow-sm',
          )}
        >
          <Icon className="size-4" aria-hidden />
        </button>
      ))}
    </div>
  )
}
