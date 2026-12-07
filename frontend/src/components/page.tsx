import type { ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'

export function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <header className="flex flex-col gap-1">
      <h1 className="text-3xl tracking-tight">{title}</h1>
      {subtitle && <p className="text-muted-foreground">{subtitle}</p>}
    </header>
  )
}

export function ErrorNotice({ error, what = 'data' }: { error: unknown; what?: string }) {
  const message = error instanceof Error ? error.message : 'Unknown error'
  return (
    <p role="alert" className="rounded-(--radius) border border-negative p-4 text-negative">
      Could not load {what}. {message}
    </p>
  )
}

export function EmptyNotice({ children }: { children: ReactNode }) {
  return <p className="rounded-(--radius) border border-dashed border-border p-4 text-muted-foreground">{children}</p>
}

/**
 * Renders loading / error states, then children with the data.
 * Once data exists it keeps rendering it: a failed background refetch shows a banner above the children
 * instead of replacing them (so a page with unsaved input never unmounts because of a refetch error).
 */
export function QueryState<T>({
  query,
  what,
  children,
}: {
  query: UseQueryResult<T>
  what?: string
  children: (data: T) => ReactNode
}) {
  if (query.data === undefined) {
    if (query.isPending) return <p className="text-muted-foreground">Loading…</p>
    if (query.isError) return <ErrorNotice error={query.error} what={what} />
    return null
  }
  return (
    <>
      {query.isError && (
        <p role="alert" className="mb-4 rounded-(--radius) border border-negative p-3 text-sm text-negative">
          Could not refresh {what ?? 'data'}: {query.error instanceof Error ? query.error.message : 'unknown error'}. Showing the last
          loaded version.
        </p>
      )}
      {children(query.data)}
    </>
  )
}
