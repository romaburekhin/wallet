import { describe, expect, it } from 'vitest'
import { groupUnpriced, type UnpricedRow } from './refreshReport'

const row = (position_id: number, status: 'failed' | 'no_source', message: string | null = null): UnpricedRow => ({ position_id, status, message })
const names: Record<number, string> = { 1: 'Alpha bond', 2: 'Beta bond', 3: 'Gamma share', 4: 'Delta fund', 5: 'Epsilon coin' }
const nameOf = (id: number) => names[id]

describe('groupUnpriced', () => {
  it('puts rows with the same reason in one group, failures first, larger groups first', () => {
    const groups = groupUnpriced(
      [
        row(4, 'no_source'),
        row(1, 'failed', 'Source A is not answering (ConnectError: handshake failed)'),
        row(5, 'failed', 'no quote on or before 2026-01-09'),
        row(2, 'failed', 'Source A is not answering (ConnectError: handshake failed)'),
        row(3, 'no_source'),
      ],
      nameOf,
    )
    expect(groups.map((g) => [g.reason, g.names])).toEqual([
      ['Source A is not answering', ['Alpha bond', 'Beta bond']],
      ['no quote on or before 2026-01-09', ['Epsilon coin']],
      ['No price source', ['Delta fund', 'Gamma share']],
    ])
  })

  it('keeps the technical part of a message as the detail, not in the reason', () => {
    const [g] = groupUnpriced([row(1, 'failed', 'Source A is not answering (ConnectError: handshake failed)')], nameOf)
    expect(g.reason).toBe('Source A is not answering')
    expect(g.detail).toBe('ConnectError: handshake failed')
  })

  it('has no detail for a message without a parenthesis, and a fallback reason for a failure without a message', () => {
    const groups = groupUnpriced([row(1, 'failed', 'no quote on or before 2026-01-09'), row(2, 'failed')], nameOf)
    expect(groups.map((g) => [g.reason, g.detail])).toEqual([
      ['Could not get a price', undefined],
      ['no quote on or before 2026-01-09', undefined],
    ])
  })

  it('sorts names within a group alphabetically', () => {
    const [g] = groupUnpriced([row(2, 'no_source'), row(1, 'no_source')], nameOf)
    expect(g.names).toEqual(['Alpha bond', 'Beta bond'])
  })
})
