import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ThemeContext, type Mode, type ModePref } from './theme'

const KEY_MODE = 'wallet.mode'

// localStorage can throw (private mode, blocked storage), so every access is guarded.
function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* ignore: the choice just won't persist */
  }
}

function initialModePref(): ModePref {
  const v = read(KEY_MODE)
  return v === 'light' || v === 'dark' || v === 'classic' ? v : 'system'
}

const query = '(prefers-color-scheme: dark)'

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [modePref, setModePrefState] = useState<ModePref>(initialModePref)
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(query).matches)

  useEffect(() => {
    const mq = window.matchMedia(query)
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const mode: Mode = modePref === 'system' ? (systemDark ? 'dark' : 'light') : modePref

  useEffect(() => {
    document.documentElement.dataset.mode = mode
  }, [mode])

  const setModePref = useCallback((m: ModePref) => {
    setModePrefState(m)
    write(KEY_MODE, m)
  }, [])

  const value = useMemo(
    () => ({ modePref, setModePref, mode }),
    [modePref, setModePref, mode],
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
