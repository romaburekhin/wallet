import { Moon, Palette, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTheme, type Mode } from '@/theme/theme'

const MODES: { id: Mode; label: string; Icon: typeof Sun }[] = [
  { id: 'light', label: 'Light theme', Icon: Sun },
  { id: 'dark', label: 'Dark theme', Icon: Moon },
  { id: 'classic', label: 'Classic theme', Icon: Palette },
]

/**
 * Light / dark / Classic switch. Until the user picks one, the theme follows the system and the switch shows the theme in effect;
 * a click stores the explicit choice.
 */
export function ModeToggle({ className }: { className?: string }) {
  const { mode, setModePref } = useTheme()
  return (
    <div role="radiogroup" aria-label="Theme" className={cn('inline-flex rounded-(--radius) bg-muted p-1', className)}>
      {MODES.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={mode === id}
          aria-label={label}
          title={label}
          onClick={() => setModePref(id)}
          className={cn(
            'grid size-8 place-items-center rounded-[calc(var(--radius)*0.7)] text-muted-foreground transition-colors',
            mode === id && 'bg-card text-foreground shadow-sm',
          )}
        >
          <Icon className="size-4" aria-hidden />
        </button>
      ))}
    </div>
  )
}
