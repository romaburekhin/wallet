import type { UnpricedGroup } from './refreshReport'

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * The rows a refresh left without a new price, one line per reason: a single row reads "Name — reason"; several rows with the
 * same reason fold into "Reason — N positions", with the names (and the technical detail) inside.
 */
export function UnpricedReport({ groups }: { groups: UnpricedGroup[] }) {
  return (
    <ul aria-label="Rows without a new price" className="-mt-2 flex flex-col gap-1 text-sm text-muted-foreground">
      {groups.map((g) => (
        <li key={`${g.failed ? 'f' : 'n'}|${g.reason}|${g.detail ?? ''}`}>
          {g.names.length === 1 ? (
            <span title={g.detail}>
              {g.names[0]} — {g.reason}
            </span>
          ) : (
            <details>
              <summary className="cursor-pointer">
                {capital(g.reason)} — {g.names.length} positions
              </summary>
              <p className="mt-1 pl-4">{g.names.join(', ')}</p>
              {g.detail && <p className="mt-1 pl-4 text-xs">{g.detail}</p>}
            </details>
          )}
        </li>
      ))}
    </ul>
  )
}
