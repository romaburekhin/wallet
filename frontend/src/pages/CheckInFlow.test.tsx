import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { insertAtCaret, typeOver } from '@/test/typing'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { localToday } from '@/lib/dates'
import { CheckInPage } from './CheckInPage'
import { HistoryPage } from './HistoryPage'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter(
    [
      { path: 'check-in', element: <CheckInPage /> },
      { path: 'history/:id?', element: <HistoryPage /> },
    ],
    { initialEntries: ['/check-in'] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, client }
}

const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))

describe('check-in wizard on mocks', () => {
  it('start week, edit a balance, finalize, land in History', async () => {
    renderApp()

    // The default date is today (the latest final snapshot is 2026-11-14); this test then picks a Saturday.
    const date = (await screen.findByLabelText('Week date')) as HTMLInputElement
    expect(date.value).toBe(localToday())
    fireEvent.change(date, { target: { value: '2026-11-21' } })
    await click('Start week')
    await screen.findByText(/Week of Nov 21, 2026/)

    await click('Continue') // rates, unchanged
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '700 000,5' } })
    fireEvent.blur(card)
    await screen.findByText('All changes saved')

    for (const next of ['Deposits', 'Receivables & Liabilities', 'Shares', 'Bonds', 'Funds', 'Crypto']) await click(`Next: ${next}`)
    await click('Next: Interest received')
    await screen.findByRole('heading', { name: 'November 2026: interest received' })
    await click('Continue to review')
    await screen.findByRole('heading', { name: 'Review' })
    await click('Finalize')

    // History shows the finalized week, which can be reopened.
    await screen.findByRole('heading', { name: 'Nov 21, 2026' })
    await screen.findByRole('button', { name: 'Reopen' })

    const finalSnapshot = (await mockApi.snapshots()).find((s) => s.date === '2026-11-21')!
    expect(finalSnapshot.status).toBe('final')
    const detail = await mockApi.snapshot(finalSnapshot.id)
    expect(detail.items.find((i) => i.position_name === 'Debit card')?.value_ccy).toBe('700000.5000')
  })

  it('keeps typed input and shows an error when saving fails, then recovers on retry', async () => {
    renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement

    // Make the next save fail.
    const detail = (await mockApi.snapshots()).find((s) => s.status === 'draft')!
    const original = mockApi.upsertItems
    mockApi.upsertItems = async () => {
      throw new Error('Server is down')
    }
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '123' } })
    fireEvent.blur(card)
    await screen.findByText(/Could not save: Server is down/)
    expect(card.value).toBe('123') // never lost

    mockApi.upsertItems = original
    await click('Try again')
    await screen.findByText('All changes saved')
    expect((await mockApi.snapshot(detail.id)).items.find((i) => i.position_name === 'Debit card')?.value_ccy).toBe('123.0000')
  })

  it('rejects an ambiguous number inline and does not save it', async () => {
    renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '1,234' } })
    fireEvent.blur(card)
    await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
    expect(card.title).toMatch(/could mean/)
  })

  it('mock: deleting a reopened draft restores the final week, deleting a new draft removes it', async () => {
    const latest = (await mockApi.snapshots())[0]
    const before = await mockApi.snapshot(latest.id)
    await mockApi.reopen(latest.id, { reason: 'typo' })
    await mockApi.deleteSnapshot(latest.id)
    expect(await mockApi.snapshot(latest.id)).toEqual(before)

    const fresh = await mockApi.createSnapshot({ date: '2026-11-21' })
    await mockApi.deleteSnapshot(fresh.id)
    expect((await mockApi.snapshots()).some((x) => x.id === fresh.id)).toBe(false)
  })

  it('holds navigation while a save is pending, then lets it through once saved', async () => {
    const { router } = renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '4242' } })
    fireEvent.blur(card)
    await act(async () => {
      await router.navigate('/history')
    })
    expect(screen.queryByRole('dialog')).toBeNull() // an ordinary pending save just makes navigation wait
    await waitFor(() => expect(router.state.location.pathname).toBe('/history'))
    const draft = (await mockApi.snapshots()).find((x) => x.status === 'draft')!
    expect((await mockApi.snapshot(draft.id)).items.find((i) => i.position_name === 'Debit card')?.value_ccy).toBe('4242.0000')
  })

  it('asks before leaving when a save failed, and Stay keeps the typed input', async () => {
    const { router } = renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    const original = mockApi.upsertItems
    mockApi.upsertItems = async () => {
      throw new Error('Server is down')
    }
    try {
      fireEvent.focus(card)
      fireEvent.change(card, { target: { value: '4242' } })
      fireEvent.blur(card)
      await screen.findByText(/Could not save: Server is down/)
      await act(async () => {
        await router.navigate('/history')
      })
      const dialog = await screen.findByRole('dialog', { name: 'Leave with unsaved changes?' })
      expect(dialog.textContent).toMatch(/Edits that could not be saved will be lost\./)
      expect(router.state.location.pathname).toBe('/check-in')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stay and fix' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(router.state.location.pathname).toBe('/check-in')
      expect(card.value).toBe('4 242')
    } finally {
      mockApi.upsertItems = original
    }
  })

  it('warns on tab close while there is unsaved input', async () => {
    renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '1,234' } }) // invalid: stays unsaved
    fireEvent.blur(card)
    await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('uses qty and price for a row whose position was reclassified to a fund during the draft', async () => {
    const { client } = renderApp()
    await click('Start week')
    await click('Continue')
    await screen.findByLabelText('Debit card: balance') // a bank account: balance only
    await mockApi.updatePosition(1, { asset_class: 'fund' })
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['positions'] })
    })
    const qty = (await screen.findByLabelText('Debit card: quantity')) as HTMLInputElement
    const price = screen.getByLabelText('Debit card: price') as HTMLInputElement
    expect(screen.queryByLabelText('Debit card: balance')).toBeNull()

    const sent: unknown[][] = []
    const original = mockApi.upsertItems
    mockApi.upsertItems = async (id, inputs) => {
      sent.push(inputs)
      return original(id, inputs)
    }
    try {
      fireEvent.focus(qty)
      fireEvent.change(qty, { target: { value: '10' } })
      fireEvent.blur(qty)
      fireEvent.focus(price)
      fireEvent.change(price, { target: { value: '5,5' } })
      fireEvent.blur(price)
      await screen.findByText('All changes saved')
      const last = sent[sent.length - 1][0]
      expect(last).toEqual({ position_id: 1, qty: '10', price: '5.5' })
    } finally {
      mockApi.upsertItems = original
    }
  })

  it('mock: the reopened flag is true only for a reopened draft', async () => {
    const latest = (await mockApi.snapshots())[0]
    expect((await mockApi.snapshot(latest.id)).reopened).toBe(false)
    expect((await mockApi.reopen(latest.id, { reason: 'fix' })).reopened).toBe(true)
    expect((await mockApi.snapshot(latest.id)).reopened).toBe(true)
    expect((await mockApi.finalize(latest.id)).reopened).toBe(false)
    const fresh = await mockApi.createSnapshot({ date: '2026-11-21' })
    expect(fresh.reopened).toBe(false)
  })

  function paste(el: HTMLElement, text: string): boolean {
    const e = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { getData: () => string } }
    e.clipboardData = { getData: () => text }
    el.dispatchEvent(e)
    return e.defaultPrevented
  }

  it('Continue on the rates step needs one click after typing a rate (N1)', async () => {
    renderApp()
    await click('Start week')
    const usd = (await screen.findByLabelText('USD rate')) as HTMLInputElement
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: '91,5' } })
    fireEvent.blur(usd)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('heading', { name: 'Bank accounts & Cash' })
  })

  it('a discard that fails while a save is in flight leaves nothing stuck (N2)', async () => {
    const { router } = renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement

    let release: () => void = () => undefined
    let started = false
    const gate = new Promise<void>((r) => (release = r))
    const realUpsert = mockApi.upsertItems
    const realDelete = mockApi.deleteSnapshot
    mockApi.upsertItems = async (id, inputs) => {
      started = true
      await gate
      return realUpsert(id, inputs)
    }
    mockApi.deleteSnapshot = async () => {
      throw new Error('delete failed')
    }
    try {
      fireEvent.focus(card)
      fireEvent.change(card, { target: { value: '4242' } })
      fireEvent.blur(card)
      await waitFor(() => expect(started).toBe(true)) // the save is in flight
      fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
      const dialog = await screen.findByRole('dialog', { name: 'Discard changes?' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }))
      release()
      await within(dialog).findByText('delete failed')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

      // Nothing is left dirty: leaving goes through and the edit reached the server.
      await act(async () => {
        await router.navigate('/history')
      })
      await waitFor(() => expect(router.state.location.pathname).toBe('/history'))
      const draft = (await mockApi.snapshots()).find((x) => x.status === 'draft')!
      expect((await mockApi.snapshot(draft.id)).items.find((i) => i.position_name === 'Debit card')?.value_ccy).toBe('4242.0000')
    } finally {
      mockApi.upsertItems = realUpsert
      mockApi.deleteSnapshot = realDelete
    }
  })

  describe('grouped input saves what was typed', () => {
    const draftCard = async () => {
      const draft = (await mockApi.snapshots()).find((x) => x.status === 'draft')!
      return (await mockApi.snapshot(draft.id)).items.find((i) => i.position_name === 'Debit card')?.value_ccy
    }
    async function openCard() {
      const view = renderApp()
      await click('Start week')
      await click('Continue')
      const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
      fireEvent.focus(card)
      return { ...view, card }
    }

    it.each([
      ['10000000', '10 000 000', '10000000.0000'],
      ['1,000,000', '1,000,000', '1000000.0000'],
      ['1,234.567', '1,234.567', '1234.567'],
      ['1234,56', '1 234,56', '1234.5600'],
      ['-1234', '-1 234', '-1234.0000'],
    ])('typing %s shows %s and saves %s', async (typed, shown, saved) => {
      const { card } = await openCard()
      typeOver(card, typed)
      expect(card.value).toBe(shown)
      fireEvent.blur(card)
      await waitFor(async () => expect(Number(await draftCard())).toBe(Number(saved)))
      await waitFor(() => expect(card.className).not.toMatch(/border-primary/)) // saved: nothing left dirty
    })

    it('1,000 stays as typed, shows the ambiguity error after blur, saves nothing and blocks leaving', async () => {
      const { card, router } = await openCard()
      const before = await draftCard()
      typeOver(card, '1,000')
      fireEvent.blur(card)
      await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
      expect(card.title).toMatch(/could mean/)
      expect(card.value).toBe('1,000')
      expect(await draftCard()).toBe(before)
      await act(async () => {
        await router.navigate('/history')
      })
      await screen.findByRole('dialog', { name: 'Leave with unsaved changes?' })
    })

    it('1234 56 keeps the typed space, shows the misplaced-separator error and is not saved as 123456', async () => {
      const { card } = await openCard()
      const before = await draftCard()
      typeOver(card, '1234 56')
      expect(card.value).toBe('1 234 56')
      fireEvent.blur(card)
      await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
      expect(card.value).toBe('1 234 56')
      expect(await draftCard()).toBe(before)
    })

    it('a 1,500 insertion (paste, drop) stays visible and gives the same error, never a saved number', async () => {
      const { card } = await openCard()
      const before = await draftCard()
      insertAtCaret(card, '1,500')
      fireEvent.blur(card)
      await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
      expect(card.value).toBe('1,500')
      expect(await draftCard()).toBe(before)
    })

    it('an inserted ₽1,250,000.00 is an error, not a silent save', async () => {
      const { card } = await openCard()
      const before = await draftCard()
      insertAtCaret(card, '₽1,250,000.00')
      fireEvent.blur(card)
      await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
      expect(await draftCard()).toBe(before)
    })
  })

  it('pasting a single spreadsheet cell works, interior line breaks are rejected, and the error clears on blur (N3, N4)', async () => {
    const { router } = renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    expect(paste(card, '1234\r\n')).toBe(false)
    expect(card.getAttribute('aria-invalid')).toBeNull()

    expect(paste(card, '12\n34')).toBe(true)
    await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
    fireEvent.blur(card)
    await waitFor(() => expect(card.getAttribute('aria-invalid')).toBeNull())

    await act(async () => {
      await router.navigate('/history')
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(router.state.location.pathname).toBe('/history'))
  })

  it('a rate typed but never left is committed when navigating away (N5)', async () => {
    const { router } = renderApp()
    await click('Start week')
    const usd = (await screen.findByLabelText('USD rate')) as HTMLInputElement
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: '92' } }) // no blur: the user hits Back with focus in the field
    await act(async () => {
      await router.navigate('/history')
    })
    await waitFor(() => expect(router.state.location.pathname).toBe('/history'))
    const draft = (await mockApi.snapshots()).find((x) => x.status === 'draft')!
    expect((await mockApi.fxRates(draft.date)).find((r) => r.ccy === 'USD')?.rate_to_base).toBe('92.00000000')
  })

  it('reopening the latest final week keeps each row in its own class after a mid-draft reclassification', async () => {
    const latest = (await mockApi.snapshots())[0]
    await mockApi.reopen(latest.id, { reason: 'fix' })
    const { client } = renderApp()
    await screen.findByText('reopened')
    await click('Continue') // rates
    fireEvent.click(within(screen.getByRole('list', { name: 'Check-in steps' })).getByRole('button', { name: /Shares/ }))
    await screen.findByLabelText('Large Bank shares: quantity') // a share: quantity and price
    await mockApi.updatePosition(11, { asset_class: 'bank_cash' })
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['positions'] })
    })
    await waitFor(() => expect(client.isFetching()).toBe(0))
    // The server validates a reopened row against the item's class (share), so the row stays qty x price.
    expect(screen.getByLabelText('Large Bank shares: quantity')).toBeTruthy()
    expect(screen.queryByLabelText('Large Bank shares: balance')).toBeNull()
  })

  it('a rate whose save failed after navigation was blocked keeps its text and error, and Continue stays blocked', async () => {
    const { router } = renderApp()
    await click('Start week')
    const usd = (await screen.findByLabelText('USD rate')) as HTMLInputElement
    let release: () => void = () => undefined
    let started = false
    const gate = new Promise<void>((r) => (release = r))
    const realPut = mockApi.putFxRates
    mockApi.putFxRates = async () => {
      started = true
      await gate
      throw new Error('rates down')
    }
    try {
      usd.focus()
      fireEvent.change(usd, { target: { value: '92' } })
      fireEvent.keyDown(usd, { key: 'Enter' }) // blur: the save is in flight
      await waitFor(() => expect(started).toBe(true))
      await act(async () => {
        await router.navigate('/history') // blocked; the page commits the typed rate again
      })
      release()
      const dialog = await screen.findByRole('dialog', { name: 'Leave with unsaved changes?' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stay and fix' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

      fireEvent.focus(usd)
      fireEvent.blur(usd) // leaving the field with no new typing must not clear a save error
      expect(usd.value).toBe('92')
      expect(usd.getAttribute('aria-invalid')).toBe('true')
      expect(screen.getByText('rates down')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      await new Promise((r) => setTimeout(r, 30))
      expect(screen.queryByRole('heading', { name: 'Bank accounts & Cash' })).toBeNull()
      expect(router.state.location.pathname).toBe('/check-in')
    } finally {
      mockApi.putFxRates = realPut
    }
  })

  it('a confirmed discard does not commit rates typed earlier', async () => {
    const { router } = renderApp()
    await click('Start week')
    await click('Continue')
    const card = (await screen.findByLabelText('Debit card: balance')) as HTMLInputElement
    fireEvent.focus(card)
    fireEvent.change(card, { target: { value: '1,234' } }) // invalid: keeps the editor unsaved
    fireEvent.blur(card)
    await waitFor(() => expect(card.getAttribute('aria-invalid')).toBe('true'))
    await click('Back')
    const usd = (await screen.findByLabelText('USD rate')) as HTMLInputElement
    fireEvent.focus(usd)
    fireEvent.change(usd, { target: { value: '92' } }) // typed, never left

    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const realDelete = mockApi.deleteSnapshot
    const realPut = mockApi.putFxRates
    let puts = 0
    mockApi.putFxRates = async (date, rates) => {
      puts += 1
      return realPut(date, rates)
    }
    mockApi.deleteSnapshot = async (id) => {
      await gate
      return realDelete(id)
    }
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
      const dialog = await screen.findByRole('dialog', { name: 'Discard changes?' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }))
      await act(async () => {
        await router.navigate('/history') // blocked while the discard is still running
      })
      release()
      await waitFor(() => expect(router.state.location.pathname).toBe('/history'))
      expect(puts).toBe(0)
    } finally {
      mockApi.putFxRates = realPut
      mockApi.deleteSnapshot = realDelete
    }
  })
})

