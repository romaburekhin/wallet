import { createContext, useContext } from 'react'

export type ModePref = 'system' | 'light' | 'dark'
export type Mode = 'light' | 'dark'

export interface ThemeState {
  modePref: ModePref
  setModePref: (m: ModePref) => void
  /** Resolved light/dark (system preference applied). */
  mode: Mode
}

export const ThemeContext = createContext<ThemeState | null>(null)

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider')
  return ctx
}
