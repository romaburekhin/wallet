import { ArrowDown, ArrowUp } from 'lucide-react'
import { ariaSort, type SortState } from '@/lib/sorting'
import { cn } from '@/lib/utils'

/** A table column header that sorts on click; the arrow shows only on the sorted column. */
export function SortHeader<K extends string>({
  label,
  sortKey,
  state,
  onSort,
  align = 'right',
  className,
}: {
  label: string
  sortKey: K
  state: SortState<K> | null
  onSort: (key: K) => void
  align?: 'left' | 'right'
  className?: string
}) {
  const active = state?.key === sortKey
  const Arrow = state?.dir === 'asc' ? ArrowUp : ArrowDown
  return (
    <th scope="col" aria-sort={ariaSort(state, sortKey)} className={cn('py-2 font-medium', align === 'right' ? 'text-right' : 'text-left', className)}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn('inline-flex items-center gap-1 rounded-sm hover:text-foreground', align === 'right' && 'flex-row-reverse', active && 'text-foreground')}
      >
        {label}
        <Arrow className={cn('size-3.5', !active && 'invisible')} aria-hidden />
      </button>
    </th>
  )
}
