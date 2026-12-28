// Calendar-date helpers on ISO strings (YYYY-MM-DD). Everything runs in UTC so the result never depends on
// the browser's time zone or daylight saving.

const DAY = 86_400_000

function toUtc(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`)
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function addDays(iso: string, days: number): string {
  return fromUtc(toUtc(iso) + days * DAY)
}

/** The first Saturday strictly after the given date. */
export function nextSaturdayAfter(iso: string): string {
  const weekday = new Date(toUtc(iso)).getUTCDay() // 0 = Sunday ... 6 = Saturday
  const ahead = ((6 - weekday + 7) % 7) || 7
  return addDays(iso, ahead)
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && fromUtc(toUtc(value)) === value
}

const MOSCOW = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' })

/** Today's calendar date in Moscow: the day the server counts bond dates from. */
export function moscowToday(now: Date = new Date()): string {
  const parts = Object.fromEntries(MOSCOW.formatToParts(now).map((p) => [p.type, p.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

/** Today's calendar date in the browser's own time zone (what the user means by "today"). */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
