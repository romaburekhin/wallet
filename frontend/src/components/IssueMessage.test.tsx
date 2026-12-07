import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { IssueMessage } from './IssueMessage'

afterEach(cleanup)

const amountsOf = (text: string) => {
  const { container } = render(<IssueMessage text={text} />)
  return {
    text: container.textContent,
    amounts: [...container.querySelectorAll('span[data-amount]')].map((a) => ({ text: a.textContent, nowrap: a.className.includes('whitespace-nowrap') })),
  }
}

describe('IssueMessage', () => {
  it('keeps the text as is and wraps each amount, sign and symbol included, in a no-wrap span', () => {
    const message = 'Mortgage changed by -₽1,235 since the previous snapshot (₽250,000 to ₽248,765).'
    const { text, amounts } = amountsOf(message)
    expect(text).toBe(message)
    expect(amounts).toEqual([
      { text: '-₽1,235', nowrap: true },
      { text: '₽250,000', nowrap: true },
      { text: '₽248,765', nowrap: true },
    ])
  })

  it('handles a plus sign, other symbols and a message without amounts', () => {
    expect(amountsOf('Savings changed by +$12.50.').amounts).toEqual([{ text: '+$12.50', nowrap: true }])
    const plain = amountsOf('Cash is active but has no row in this snapshot.')
    expect(plain.amounts).toEqual([])
    expect(plain.text).toBe('Cash is active but has no row in this snapshot.')
  })
})
