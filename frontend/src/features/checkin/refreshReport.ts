// The Refresh prices report: rows that got no new price, grouped by reason so one outage reads as one line.

export interface UnpricedRow {
  position_id: number
  status: 'failed' | 'no_source'
  message?: string | null
}

export interface UnpricedGroup {
  /** What went wrong, in plain words ("MOEX is not answering"). */
  reason: string
  /** The technical part of the message (what was in parentheses), shown only when the group is opened. */
  detail?: string
  failed: boolean
  /** Position names, alphabetical. */
  names: string[]
}

const NO_SOURCE = 'No price source'
const FAILED = 'Could not get a price'

/** "Reason (technical detail)" → reason and detail; a message without a trailing parenthesis has no detail. */
function split(message: string): { reason: string; detail?: string } {
  const open = message.indexOf(' (')
  if (open > 0 && message.endsWith(')')) return { reason: message.slice(0, open), detail: message.slice(open + 2, -1) }
  return { reason: message }
}

/** Groups by the full message (same reason and detail), failures first, then larger groups, then by reason. */
export function groupUnpriced(rows: readonly UnpricedRow[], nameOf: (positionId: number) => string): UnpricedGroup[] {
  const groups = new Map<string, UnpricedGroup>()
  for (const r of rows) {
    const failed = r.status === 'failed'
    const message = r.message?.trim() || (failed ? FAILED : NO_SOURCE)
    const key = `${failed ? 'f' : 'n'}|${message}`
    let group = groups.get(key)
    if (!group) {
      group = { ...split(message), failed, names: [] }
      groups.set(key, group)
    }
    group.names.push(nameOf(r.position_id))
  }
  const list = [...groups.values()]
  for (const g of list) g.names.sort((a, b) => a.localeCompare(b))
  return list.sort((a, b) => Number(b.failed) - Number(a.failed) || b.names.length - a.names.length || a.reason.localeCompare(b.reason))
}
