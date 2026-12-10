import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Card({ className, ...props }: ComponentProps<'section'>) {
  return (
    <section
      className={cn(
        'rounded-(--radius) border border-(--card-border) bg-card p-(--pad) text-card-foreground shadow-(--shadow-card)',
        className,
      )}
      {...props}
    />
  )
}

export function CardTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('text-[20px] leading-6 font-normal tracking-[-0.5px] text-card-foreground', className)} {...props} />
}
