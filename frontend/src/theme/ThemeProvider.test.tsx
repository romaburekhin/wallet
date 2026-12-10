import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { resetMockState, setMockDelay } from '@/api/mocks'
import { SettingsPage } from '@/pages/PlaceholderPages'
import { ModeToggle } from '@/components/layout/ThemeControls'
import { ThemeProvider } from './ThemeProvider'

let systemDark = false

function renderSwitch() {
  return render(
    <ThemeProvider>
      <ModeToggle />
    </ThemeProvider>,
  )
}

const checked = (name: string) => screen.getByRole('radio', { name }).getAttribute('aria-checked')
const dataMode = () => document.documentElement.dataset.mode

beforeEach(() => {
  systemDark = false
  window.matchMedia = ((query: string) => ({
    matches: systemDark,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia
  localStorage.clear()
  delete document.documentElement.dataset.mode
  setMockDelay(0)
  resetMockState()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('theme switch with Classic', () => {
  it('shows three buttons and follows the system until a choice is made', () => {
    systemDark = true
    renderSwitch()
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual(['Light theme', 'Dark theme', 'Classic theme'])
    expect(dataMode()).toBe('dark')
    expect(checked('Dark theme')).toBe('true')
    expect(checked('Classic theme')).toBe('false')
  })

  it('choosing Classic sets data-mode classic and persists it', () => {
    renderSwitch()
    fireEvent.click(screen.getByRole('radio', { name: 'Classic theme' }))
    expect(dataMode()).toBe('classic')
    expect(localStorage.getItem('wallet.mode')).toBe('classic')
    expect(checked('Classic theme')).toBe('true')
    expect(checked('Light theme')).toBe('false')
    fireEvent.click(screen.getByRole('radio', { name: 'Dark theme' }))
    expect(dataMode()).toBe('dark')
    expect(checked('Classic theme')).toBe('false')
  })

  it('restores a stored Classic choice even when the system is dark', () => {
    systemDark = true
    localStorage.setItem('wallet.mode', 'classic')
    renderSwitch()
    expect(dataMode()).toBe('classic')
    expect(checked('Classic theme')).toBe('true')
  })

  it('falls back to the system on a garbage stored value', () => {
    systemDark = true
    localStorage.setItem('wallet.mode', 'neon')
    renderSwitch()
    expect(dataMode()).toBe('dark')
  })

  it('survives localStorage throwing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    renderSwitch()
    expect(dataMode()).toBe('light')
    fireEvent.click(screen.getByRole('radio', { name: 'Classic theme' }))
    expect(dataMode()).toBe('classic')
  })

  it('Settings shows the same switch and changes the theme', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <SettingsPage />
        </QueryClientProvider>
      </ThemeProvider>,
    )
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Classic theme' }))
    expect(dataMode()).toBe('classic')
  })
})
