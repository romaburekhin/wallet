import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { UseQueryResult } from '@tanstack/react-query'
import { QueryState } from '@/components/page'
import { ConfirmDialog, Dialog } from '@/components/ui/dialog'

afterEach(cleanup)

function q(partial: Partial<UseQueryResult<string>>): UseQueryResult<string> {
  return partial as UseQueryResult<string>
}

describe('QueryState', () => {
  it('shows loading, then an error when there is no data yet', () => {
    const { rerender } = render(<QueryState query={q({ data: undefined, isPending: true, isError: false })}>{(d) => <p>{d}</p>}</QueryState>)
    expect(screen.getByText('Loading…')).toBeTruthy()
    rerender(<QueryState query={q({ data: undefined, isPending: false, isError: true, error: new Error('boom') })}>{(d) => <p>{d}</p>}</QueryState>)
    expect(screen.getByRole('alert').textContent).toMatch(/boom/)
  })

  it('keeps rendering the children when a background refetch fails, with a banner', () => {
    render(
      <QueryState what="the draft" query={q({ data: 'still here', isPending: false, isError: true, error: new Error('refetch down') })}>
        {(d) => <p>{d}</p>}
      </QueryState>,
    )
    expect(screen.getByText('still here')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/refetch down/)
  })
})

describe('dialog focus', () => {
  it('a destructive confirmation starts on Cancel', () => {
    render(<ConfirmDialog open destructive title="Delete?" description="Gone for good." confirmLabel="Delete" onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(document.activeElement?.textContent).toBe('Cancel')
  })

  it('a non-destructive confirmation starts on the confirm button', () => {
    render(<ConfirmDialog open title="Go?" description="Sure." confirmLabel="Go" onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(document.activeElement?.textContent).toBe('Go')
  })

  it('[data-autofocus] wins over an earlier input', () => {
    render(
      <Dialog open title="T" onClose={vi.fn()}>
        <input aria-label="first" />
        <button data-autofocus>Preferred</button>
      </Dialog>,
    )
    expect(document.activeElement?.textContent).toBe('Preferred')
  })

  it('falls back to the first field, and closes on Escape', () => {
    const onClose = vi.fn()
    render(
      <Dialog open title="T" onClose={onClose}>
        <input aria-label="first" />
        <button>Other</button>
      </Dialog>,
    )
    expect(document.activeElement?.getAttribute('aria-label')).toBe('first')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(onClose).toHaveBeenCalled()
  })
})
