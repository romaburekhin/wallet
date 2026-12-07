import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { loadScope, saveScope, useDashboardScope } from '@/lib/dashboardScope'

beforeEach(() => window.localStorage.clear())
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Probe() {
  const [scope, setScope] = useDashboardScope()
  return (
    <button type="button" onClick={() => setScope(scope === 'all' ? 'invest' : 'all')}>
      {scope}
    </button>
  )
}

describe('dashboard scope storage', () => {
  it('is the whole portfolio by default and for an unknown stored value', () => {
    expect(loadScope()).toBe('all')
    window.localStorage.setItem('wallet.dashboardScope', 'something else')
    expect(loadScope()).toBe('all')
  })

  it('remembers the choice', () => {
    saveScope('invest')
    expect(loadScope()).toBe('invest')
  })

  it('survives storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(loadScope()).toBe('all')
    expect(() => saveScope('invest')).not.toThrow()
  })

  it('starts from the stored scope, and the hook stores a change', () => {
    saveScope('invest')
    render(<Probe />)
    expect(screen.getByRole('button').textContent).toBe('invest')
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button').textContent).toBe('all')
    expect(window.localStorage.getItem('wallet.dashboardScope')).toBe('all')
  })

  it('still switches in memory when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    render(<Probe />)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button').textContent).toBe('invest')
  })
})
