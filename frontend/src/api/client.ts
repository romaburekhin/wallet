import createClient from 'openapi-fetch'
import type { paths } from './schema'

// Typed client generated from docs/openapi.json (`npm run gen:api`). Never edit schema.d.ts by hand.
// Money fields arrive as decimal strings ("1234.5600"): format them, never parseFloat for math.
export const api = createClient<paths>({ baseUrl: typeof location !== 'undefined' ? location.origin : '/' })
