import { Moon, Palette, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTheme, type Mode } from '@/theme/theme'

const MODES: { id: Mode; label: string; text: string; Icon: typeof Sun }[] = [
  { id: 'light', label: 'Light theme', text: 'Light', Icon: Sun },
  { id: 'dark', label: 'Dark theme', text: 'Dark', Icon: Moon },
  { id: 'classic', label: 'Classic theme', text: 'Classic', Icon: Palette },
]

/**
 * Light / dark / Classic switch. Until the user picks one, the theme follows the system and the switch shows the theme in effect;
 * a click stores the explicit choice.
 */
export function ModeToggle({ className }: { className?: string }) {
  const { mode, setModePref } = useTheme()
  return (
    <div role="radiogroup" aria-label="Theme" className={cn('inline-flex rounded-(--radius) bg-muted p-1', className)}>
      {MODES.map(({ id, label, text, Icon }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={mode === id}
          aria-label={label}
          title={label}
          onClick={() => setModePref(id)}
          className={cn(
            'inline-flex h-8 items-center gap-2 rounded-[calc(var(--radius)*0.7)] px-3 text-sm text-muted-foreground transition-colors hover:text-foreground',
            mode === id && 'bg-card font-medium text-foreground shadow-sm ring-1 ring-pill-border',
          )}
        >
          <Icon className="size-4" aria-hidden />
          <span aria-hidden>{text}</span>
        </button>
      ))}
    </div>
  )
}
