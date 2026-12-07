import type { components } from '@/api/schema'

type PriceOrigin = components['schemas']['PriceOrigin']

/**
 * The page of the instrument at the source its price came from; null for origins without a page (manual, last week) or
 * an instrument without an external id. A MOEX face value points at the MOEX issue page too.
 */
export function priceSourceUrl(origin: PriceOrigin | null, externalId: string | null | undefined): string | null {
  const id = externalId?.trim()
  if (!origin || !id) return null
  const code = encodeURIComponent(id)
  switch (origin) {
    case 'moex':
    case 'face_value':
      return `https://www.moex.com/ru/issue.aspx?code=${code}`
    case 'yahoo':
      return `https://finance.yahoo.com/quote/${code}`
    case 'coingecko':
      return `https://www.coingecko.com/en/coins/${code}`
    default:
      return null
  }
}
