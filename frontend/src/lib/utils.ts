import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { isNegative, roundsToZero } from '@/lib/money'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Text colour of a change: green, red, or grey when it rounds to zero (|delta| < 0.5 shows as "₽0" and is neither). */
export function deltaClass(delta: string): string {
  return roundsToZero(delta) ? 'text-muted-foreground' : isNegative(delta) ? 'text-negative' : 'text-positive'
}

/** The soft, neutral highlight of a row with a large change: a hint (often the owner's own deposit), not a problem. */
export const LARGE_CHANGE_ROW = 'bg-highlight'
