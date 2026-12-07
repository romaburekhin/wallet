/** Known banks: distinct non-empty `institution` values of the positions, sorted. */
export function knownBanks(positions: readonly { institution?: string | null }[] | undefined): string[] {
  const set = new Set<string>()
  for (const p of positions ?? []) {
    const name = p.institution?.trim()
    if (name) set.add(name)
  }
  return [...set].sort((a, b) => a.localeCompare(b))
}
