function validationMessage(detail: unknown[]): string | undefined {
  const parts = detail
    .map((d) => {
      if (typeof d !== 'object' || d === null || !('msg' in d) || typeof d.msg !== 'string') return undefined
      const loc = 'loc' in d && Array.isArray(d.loc) ? d.loc.filter((x) => x !== 'body').join('.') : ''
      return loc ? `${loc}: ${d.msg}` : d.msg
    })
    .filter((x): x is string => Boolean(x))
  return parts.length ? parts.join('; ') : undefined
}

export function apiErrorMessage(status: number, error: unknown): string {
  if (status === 501) return 'Not implemented on the backend yet'
  const detail = typeof error === 'object' && error !== null && 'detail' in error ? error.detail : undefined
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const m = validationMessage(detail)
    if (m) return m
  }
  return `Request failed (HTTP ${status})`
}

export class ApiError extends Error {
  status: number
  /** The raw `detail` of the response (string, validation array) when there was one. */
  detail: unknown
  constructor(status: number, error: unknown) {
    super(apiErrorMessage(status, error))
    this.status = status
    this.detail = typeof error === 'object' && error !== null && 'detail' in error ? error.detail : undefined
  }
}
