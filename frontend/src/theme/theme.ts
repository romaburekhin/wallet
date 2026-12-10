import { createContext, useContext } from 'react'

/** `system` follows the OS light/dark setting until a choice is made. */
export type ModePref = 'system' | 'light' | 'dark' | 'classic'
/** The theme in effect, as set on <html data-mode>. Classic is a light-only theme of its own. */
export type Mode = 'light' | 'dark' | 'classic'

export interface ThemeState {
  modePref: ModePref
  setModePref: (m: ModePref) => void
  /** Resolved theme (system preference applied, so never `system`). */
  mode: Mode
}

export const ThemeContext = createContext<ThemeState | null>(null)

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider')
  return ctx
}
