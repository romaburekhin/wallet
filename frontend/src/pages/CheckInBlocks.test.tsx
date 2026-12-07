import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mockApi, resetMockState, setMockDelay } from '@/api/mocks'
import { CheckInPage } from './CheckInPage'

afterEach(cleanup)
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

function renderApp(step: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })
  const router = createMemoryRouter([{ path: 'check-in', element: <CheckInPage /> }], { initialEntries: [`/check-in?step=${step}`] })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

const stepper = () => within(screen.getByRole('list', { name: 'Check-in steps' }))
/** Clicks a stepper button by its label (the step number in front of it is ignored). */
const goStep = (label: string) => {
  const button = stepper()
    .getAllByRole('button')
    .find((b) => b.textContent?.replace(/^\d+/, '') === label)
  if (!button) throw new Error(`No step ${label}`)
  fireEvent.click(button)
}
const draftDetail = async () => mockApi.snapshot((await mockApi.snapshots()).find((s) => s.status === 'draft')!.id)
const stepOf = (router: ReturnType<typeof renderApp>) => new URLSearchParams(router.state.location.search).get('step')

/** A draft in the usual place, rendered on one step; waits for the step's heading and its first row. */
async function open(step: string, heading: string, row: string) {
  await mockApi.createSnapshot({ date: '2026-11-21' })
  const router = renderApp(step)
  await screen.findByRole('heading', { name: heading, level: 2 })
  if (row) await screen.findByLabelText(row)
  return router
}

const type = (label: string, text: string) => {
  const input = screen.getByLabelText(label) as HTMLInputElement
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: text } })
  fireEvent.blur(input)
}

describe('steps and URL ids', () => {
  it('has the steps in order, with short labels', async () => {
    await open('rates', 'Exchange rates', '')
    expect(stepper().getAllByRole('button').map((b) => b.textContent?.replace(/^\d+/, ''))).toEqual([
      'Rates',
      'Bank & Cash',
      'Deposits',
      'Receivables',
      'Shares',
      'Bonds',
      'Funds',
      'Crypto',
      'Interest',
      'Review',
    ])
  })

  it('walks through every step by its ?step= id and shows the full block name', async () => {
    const router = await open('rates', 'Exchange rates', '')
    const steps = [
      ['Bank & Cash', 'cash', 'Bank accounts & Cash'],
      ['Deposits', 'deposits', 'Deposits'],
      ['Receivables', 'debts', 'Receivables & Liabilities'],
      ['Shares', 'shares', 'Shares'],
      ['Bonds', 'bonds', 'Bonds'],
      ['Funds', 'funds', 'Funds'],
      ['Crypto', 'crypto', 'Crypto'],
      ['Interest', 'interest', /: interest received$/],
      ['Review', 'review', 'Review'],
    ] as const
    for (const [label, id, heading] of steps) {
      goStep(label)
      await screen.findByRole('heading', { name: heading, level: 2 })
      expect(stepOf(router)).toBe(id)
    }
  })

  it('sends the old ?step=balances to Bank & Cash', async () => {
    const router = await open('balances', 'Bank accounts & Cash', 'Debit card: balance')
    await waitFor(() => expect(stepOf(router)).toBe('cash'))
  })

  it('names the next block on the Next button; the last block leads to Interest received, then to review', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    fireEvent.click(screen.getByRole('button', { name: 'Next: Deposits' }))
    await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    expect(screen.getByRole('button', { name: 'Next: Receivables & Liabilities' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { name: 'Bank accounts & Cash', level: 2 })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { name: 'Exchange rates', level: 2 })

    goStep('Crypto')
    fireEvent.click(await screen.findByRole('button', { name: 'Next: Interest received' }))
    await screen.findByRole('heading', { name: /: interest received$/, level: 2 })
    fireEvent.click(screen.getByRole('button', { name: 'Continue to review' }))
    await screen.findByRole('heading', { name: 'Review', level: 2 })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { name: /: interest received$/, level: 2 })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { name: 'Crypto', level: 2 })
  })
})

describe('a block shows only its own classes', () => {
  it('Bank & Cash: bank accounts and cash, with the block total', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    expect(screen.getByLabelText('Cash dollars: balance')).toBeTruthy()
    expect(screen.queryByLabelText('Savings account: balance')).toBeNull()
    expect(screen.queryByLabelText('Mortgage: balance')).toBeNull()
    expect(screen.queryByLabelText('Large Bank shares: price')).toBeNull()
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Bank accounts', 'Cash'])
    expect(screen.getByLabelText('Bank accounts & Cash total').textContent).toMatch(/^₽/)
  })

  it('shows the block total change vs last week, in rubles and percent', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    // The draft starts as a copy of last week.
    expect(screen.getByLabelText('Bank accounts & Cash change vs last week').textContent).toBe('No change')
    const before = Number((await draftDetail()).items.find((i) => i.position_id === 1)!.value_ccy)
    type('Debit card: balance', String(before + 1000))
    await waitFor(() => expect(screen.getByLabelText('Bank accounts & Cash change vs last week').textContent).toMatch(/^\+₽1,000\(\+?\d+\.\d%\)$/))
    expect(screen.getByLabelText('Bank accounts & Cash change vs last week').className).toMatch(/text-positive/)
    // The other blocks keep their own change.
    goStep('Deposits')
    await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    expect(screen.getByLabelText('Deposits change vs last week').textContent).toBe('No change')
  })

  it('Receivables & Liabilities: both classes, the total is the receivables plus the (negative) liabilities', async () => {
    await open('debts', 'Receivables & Liabilities', 'Mortgage: balance')
    expect(screen.getByLabelText('Loan to Alex: balance')).toBeTruthy()
    expect(screen.getByLabelText('Credit card: balance')).toBeTruthy()
    expect(screen.queryByLabelText('Debit card: balance')).toBeNull()
    expect(screen.getByLabelText('Receivables & Liabilities total').textContent).toMatch(/^-₽/)
  })

  it('a securities step shows the rows of its class only', async () => {
    await open('funds', 'Funds', 'Index fund: price')
    expect(screen.queryByLabelText('Bitcoin: price')).toBeNull()
    expect(screen.queryByLabelText('Large Bank shares: price')).toBeNull()
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Funds'])
  })

  it('shows an empty block with an empty state and Add position', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    await mockApi.deleteItem(draft.id, 2)
    renderApp('deposits')
    await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    expect(await screen.findByText('No positions here this week. Add one to get started.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Add position' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByRole('button', { name: 'Next: Receivables & Liabilities' })).toBeTruthy()
  })
})

describe('class section bars', () => {
  it('a single-class block has no per-class bar, a two-class block keeps them', async () => {
    await open('deposits', 'Deposits', 'Savings account: balance')
    expect(screen.queryByRole('heading', { name: 'Deposits', level: 3 })).toBeNull()
    expect(screen.queryByTestId('group-total-deposit')).toBeNull()
    goStep('Bank & Cash')
    await screen.findByLabelText('Debit card: balance')
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Bank accounts', 'Cash'])
    expect(screen.getByTestId('group-total-cash')).toBeTruthy()
    // The column header sticks below the class bar when there is one, and at the very top when there is not.
    expect(screen.getAllByRole('columnheader', { name: 'Name' })[0].className).toContain('top-11')
    goStep('Deposits')
    await screen.findByLabelText('Savings account: balance')
    expect(screen.getAllByRole('columnheader', { name: 'Name' })[0].className).toContain('top-0')
    expect(screen.getAllByRole('columnheader', { name: 'Name' })[0].className).not.toContain('top-11')
  })
})

describe('Add position', () => {
  const startClass = async (step: string, heading: string, row: string) => {
    await open(step, heading, row)
    fireEvent.click(await screen.findByRole('button', { name: 'Add position' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a position' })
    return (within(dialog).getByLabelText('Asset class') as HTMLSelectElement).value
  }

  it('starts with the first class of the block', async () => {
    expect(await startClass('cash', 'Bank accounts & Cash', 'Debit card: balance')).toBe('bank_cash')
    cleanup()
    resetMockState()
    expect(await startClass('deposits', 'Deposits', 'Savings account: balance')).toBe('deposit')
    cleanup()
    resetMockState()
    expect(await startClass('debts', 'Receivables & Liabilities', 'Mortgage: balance')).toBe('receivable')
    cleanup()
    resetMockState()
    expect(await startClass('crypto', 'Crypto', 'Bitcoin: price')).toBe('crypto')
  })

  it('a position created on a step shows up there', async () => {
    await open('deposits', 'Deposits', 'Savings account: balance')
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a position' })
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Term deposit' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    expect(await screen.findByLabelText('Term deposit: balance')).toBeTruthy()
  })
})

describe('Restore archived', () => {
  const archivedNames = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Restore archived' }))
    const list = within(await screen.findByRole('list', { name: 'Archived positions' }))
    return list.getAllByRole('button').map((b) => b.getAttribute('aria-label'))
  }

  it('lists only the archived positions of the block', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    // A deposit archived and dropped from the week; the mock already has an archived bank account.
    await mockApi.updatePosition(2, { is_active: false })
    await mockApi.deleteItem(draft.id, 2)

    renderApp('cash')
    await screen.findByLabelText('Debit card: balance')
    expect(await archivedNames()).toEqual(['Restore Old e-wallet'])
    cleanup()

    renderApp('deposits')
    await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    expect(await archivedNames()).toEqual(['Restore Savings account'])
    cleanup()

    renderApp('shares')
    await screen.findByLabelText('Large Bank shares: price')
    expect(screen.queryByRole('button', { name: 'Restore archived' })).toBeNull()
  })
})

describe('positions missing from this week', () => {
  const cardOf = async () => (await screen.findByText('Active positions missing from this week')).closest('div')!

  it('lists only the positions of the block', async () => {
    const draft = await mockApi.createSnapshot({ date: '2026-11-21' })
    await mockApi.deleteItem(draft.id, 1) // Debit card, bank account
    await mockApi.deleteItem(draft.id, 2) // Savings account, deposit

    renderApp('cash')
    const cash = await cardOf()
    expect(within(cash).getByText('Debit card')).toBeTruthy()
    expect(within(cash).queryByText('Savings account')).toBeNull()
    cleanup()

    renderApp('deposits')
    const deposits = await cardOf()
    expect(within(deposits).getByText('Savings account')).toBeTruthy()
    expect(within(deposits).queryByText('Debit card')).toBeNull()
    cleanup()

    renderApp('shares')
    await screen.findByLabelText('Large Bank shares: price')
    expect(screen.queryByText('Active positions missing from this week')).toBeNull()
  })
})

describe('Refresh prices', () => {
  it('is only on the securities steps', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    for (const [label, heading] of [
      ['Bank & Cash', 'Bank accounts & Cash'],
      ['Deposits', 'Deposits'],
      ['Receivables', 'Receivables & Liabilities'],
    ]) {
      goStep(label)
      await screen.findByRole('heading', { name: heading, level: 2 })
      expect(screen.queryByRole('button', { name: /^Refresh prices/ })).toBeNull()
    }
    for (const label of ['Shares', 'Bonds', 'Funds', 'Crypto']) {
      goStep(label)
      await screen.findByRole('heading', { name: label, level: 2 })
      expect(screen.getByRole('button', { name: 'Refresh prices' })).toBeTruthy()
    }
    goStep('Review')
    await screen.findByRole('heading', { name: 'Review', level: 2 })
    expect(screen.queryByRole('button', { name: /^Refresh prices/ })).toBeNull()
  })

  it('shows its result on the step it was clicked on, and still refreshes every security', async () => {
    await open('funds', 'Funds', 'Index fund: price')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    expect(await screen.findByText(/^Updated/)).toBeTruthy()
    const d = await draftDetail()
    expect(d.items.find((i) => i.position_id === 11)!.price_origin).toBe('moex') // a share, refreshed from the funds step
    goStep('Bonds')
    await screen.findByRole('heading', { name: 'Bonds', level: 2 })
    expect(screen.queryByText(/^Updated/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Rows without a new price' })).toBeNull()
  })
})

describe('the editor survives a step change', () => {
  it('a number typed in Bank & Cash is still saved after moving to Deposits before the debounce', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    type('Debit card: balance', '4242')
    goStep('Deposits')
    await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    await waitFor(async () => expect((await draftDetail()).items.find((i) => i.position_id === 1)!.value_ccy).toBe('4242.0000'))
    goStep('Bank & Cash')
    await waitFor(() => expect((screen.getByLabelText('Debit card: balance') as HTMLInputElement).value).toBe('4 242'))
  })

  it('keeps text that is typed but not yet committed', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    const input = screen.getByLabelText('Debit card: balance') as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '777' } })
    goStep('Deposits')
    await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    goStep('Bank & Cash')
    expect(((await screen.findByLabelText('Debit card: balance')) as HTMLInputElement).value).toBe('777')
  })

  it('the Undo banner of a removed row follows to the next step', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    fireEvent.click(screen.getByRole('button', { name: /^Remove Debit card/ }))
    await screen.findByText('Removed Debit card (Bank & Cash) from this week.')
    goStep('Deposits')
    await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await draftDetail()).items.some((i) => i.position_id === 1)).toBe(true))
  })

  it('a failed save keeps its error and Try again on the other step', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    const original = mockApi.upsertItems
    mockApi.upsertItems = async () => {
      throw new Error('boom')
    }
    try {
      type('Debit card: balance', '555')
      goStep('Deposits')
      await screen.findByRole('heading', { name: 'Deposits', level: 2 })
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy()
    } finally {
      mockApi.upsertItems = original
    }
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('All changes saved')
    expect((await draftDetail()).items.find((i) => i.position_id === 1)!.value_ccy).toBe('555.0000')
  })
})

describe('Review blocker', () => {
  it('names the steps to fix as links that go there', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    const original = mockApi.upsertItems
    mockApi.upsertItems = async () => {
      throw new Error('boom')
    }
    try {
      type('Debit card: balance', '555')
      goStep('Bonds')
      await screen.findByLabelText('Eurobond 2027: price')
      type('Eurobond 2027: price', '95')
      goStep('Review')
      await screen.findByRole('heading', { name: 'Review', level: 2 })
      await screen.findByText(/Some balances are still saving or could not be saved\./)
      const notice = screen.getByText(/Some balances are still saving/).closest('p')!
      expect(notice.textContent).toBe('Some balances are still saving or could not be saved. Go back to Bank & Cash and Bonds to fix them.')
      expect((screen.getByRole('button', { name: 'Finalize' }) as HTMLButtonElement).disabled).toBe(true)
      fireEvent.click(within(notice).getByRole('button', { name: 'Bonds' }))
      await screen.findByRole('heading', { name: 'Bonds', level: 2 })
    } finally {
      mockApi.upsertItems = original
    }
  })
})

/** Makes every save fail, runs `fn`, and puts the real call back. */
async function withFailingSaves(fn: () => Promise<void>) {
  const original = mockApi.upsertItems
  mockApi.upsertItems = async () => {
    throw new Error('boom')
  }
  try {
    await fn()
  } finally {
    mockApi.upsertItems = original
  }
}

describe('a step change', () => {
  it('moves the focus to the heading of the new step', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    goStep('Deposits')
    const heading = await screen.findByRole('heading', { name: 'Deposits', level: 2 })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(heading.getAttribute('tabindex')).toBe('-1')
  })
})

describe('edits that need fixing on another step', () => {
  it('marks the step, and the skipped price refresh names it as a link', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    await withFailingSaves(async () => {
      type('Debit card: balance', '555')
      goStep('Shares')
      await screen.findByRole('heading', { name: 'Shares', level: 2 })
      await screen.findByRole('button', { name: 'Try again' })
      // The warning replaces the check mark, with a text for screen readers.
      expect(stepper().getByRole('button', { name: /Bank & Cash needs fixing/ })).toBeTruthy()
      expect(stepper().getByRole('button', { name: /Deposits$/ })).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
      const status = await screen.findByText(/Prices were not refreshed: fix/)
      expect(status.textContent).toBe('Prices were not refreshed: fix Bank & Cash first.')

      // A problem on this step too: both are named.
      type('Large Bank shares: price', '300')
      await waitFor(() => expect(stepper().getByRole('button', { name: /Shares needs fixing/ })).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
      await waitFor(() => expect(screen.getByText(/Prices were not refreshed: fix/).textContent).toBe('Prices were not refreshed: fix Bank & Cash and Shares first.'))
      fireEvent.click(within(screen.getByText(/Prices were not refreshed: fix/)).getByRole('button', { name: 'Bank & Cash' }))
      await screen.findByRole('heading', { name: 'Bank accounts & Cash', level: 2 })
    })
  })

  it('does not name steps in the Review blocker while it is merely saving', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    const original = mockApi.upsertItems
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    mockApi.upsertItems = async (...args) => {
      await gate
      return original(...args)
    }
    try {
      type('Debit card: balance', '555')
      goStep('Review')
      const notice = (await screen.findByText(/Some balances are still saving/)).closest('p')!
      expect(notice.textContent).toBe('Some balances are still saving.')
      expect(within(notice).queryByRole('button')).toBeNull()
      expect(stepper().queryByText('needs fixing')).toBeNull()
    } finally {
      release()
      mockApi.upsertItems = original
    }
  })
})

describe('a row that leaves the block', () => {
  it('reports a position reclassified in the edit dialog, with a working link', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Debit card' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Asset class'), { target: { value: 'deposit' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    const status = await screen.findByText(/^Moved Debit card to/)
    expect(status.textContent).toBe('Moved Debit card to Deposits.')
    await waitFor(() => expect(screen.queryByLabelText('Debit card: balance')).toBeNull())
    fireEvent.click(within(status).getByRole('button', { name: 'Deposits' }))
    await screen.findByLabelText('Debit card: balance')
    // The line belongs to the step it appeared on.
    expect(screen.queryByText(/^Moved Debit card/)).toBeNull()
  })

  it('says nothing when the row stays in the block', async () => {
    await open('cash', 'Bank accounts & Cash', 'Debit card: balance')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Debit card' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Asset class'), { target: { value: 'cash' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText(/^Moved /)).toBeNull()
  })

  it('does not report an add that failed', async () => {
    await open('deposits', 'Deposits', 'Savings account: balance')
    const original = mockApi.upsertItems
    mockApi.upsertItems = async () => {
      throw new Error('boom')
    }
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
      const dialog = await screen.findByRole('dialog', { name: 'Add a position' })
      fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Pocket money' } })
      fireEvent.change(within(dialog).getByLabelText('Asset class'), { target: { value: 'cash' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('boom'))
      expect(screen.queryByText(/^Added /)).toBeNull()
    } finally {
      mockApi.upsertItems = original
    }
  })

  it('reports an added position of another class with a link to its step', async () => {
    await open('deposits', 'Deposits', 'Savings account: balance')
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a position' })
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Pocket money' } })
    fireEvent.change(within(dialog).getByLabelText('Asset class'), { target: { value: 'cash' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add position' }))
    const status = await screen.findByText(/^Added Pocket money to/)
    expect(status.textContent).toBe('Added Pocket money to Bank accounts & Cash.')
    expect(screen.queryByLabelText('Pocket money: balance')).toBeNull()
    fireEvent.click(within(status).getByRole('button', { name: 'Bank accounts & Cash' }))
    await screen.findByLabelText('Pocket money: balance')
  })
})
