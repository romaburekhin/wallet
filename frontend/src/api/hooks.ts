import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './client'
import { ApiError } from './errors'
import { mockApi } from './mocks'
import type { components } from './schema'
import { investClassPoints, withRates } from '@/lib/investAssets'
import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { monthInputs } from '@/lib/plan'

export { ApiError }

type S = components['schemas']
type AssetClass = S['AssetClass']

/** Single switch: only VITE_USE_MOCKS=true (exact string) uses typed mocks; anything else calls the real API. */
export const USE_MOCKS = import.meta.env.VITE_USE_MOCKS === 'true'

function ensure<T>(r: { data?: T; error?: unknown; response: Response }): T {
  // A 2xx without a usable body (null) is as unusable as an error: callers rely on getting an object back.
  if (r.data === undefined || r.data === null) throw new ApiError(r.response.status, r.error)
  return r.data
}

/** For 204 responses: success carries no body. */
function ensureOk(r: { error?: unknown; response: Response }): void {
  if (!r.response.ok) throw new ApiError(r.response.status, r.error)
}

export const qk = {
  appState: ['app-state'] as const,
  currencies: ['currencies'] as const,
  instruments: (assetClass?: AssetClass) => ['instruments', assetClass ?? 'all'] as const,
  positions: (assetClass?: AssetClass, includeArchived?: boolean) =>
    ['positions', assetClass ?? 'all', Boolean(includeArchived)] as const,
  snapshots: ['snapshots'] as const,
  snapshot: (id: number) => ['snapshots', id] as const,
  fxRates: (date: string) => ['fx-rates', date] as const,
  historyByClass: ['history', 'by-asset-class'] as const,
  historyInvest: ['history', 'invest-portfolio'] as const,
  historyInvestByAsset: ['history', 'invest-by-asset'] as const,
  fxSeries: (ccy: string) => ['fx-series', ccy] as const,
  plans: ['plans'] as const,
  planVsActual: (year: number) => ['plans', year, 'plan-vs-actual'] as const,
  interestSummary: (year: number) => ['plans', year, 'interest-summary'] as const,
  incomeCategories: ['income-categories'] as const,
  /** Everything under `interestEntries` (lists and suggested rates) is dropped together by one invalidation. */
  interestEntries: ['interest-entries'] as const,
  interestEntryList: (year: number, month?: number) => ['interest-entries', 'list', year, month ?? 'all'] as const,
  suggestedRate: (ccy: string, date: string) => ['interest-entries', 'suggested-rate', ccy, date] as const,
}

/** The newest finalized snapshot (drafts are skipped). The list arrives newest first. */
export function latestFinal(list: S['SnapshotSummary'][]) {
  return list.find((s) => s.status === 'final')
}

export function draftOf(list: S['SnapshotSummary'][]) {
  return list.find((s) => s.status === 'draft')
}

// ---------------- queries ----------------

/** The database's data mode; the demo banner reads it. */
export function useAppState() {
  return useQuery({
    queryKey: qk.appState,
    queryFn: () => (USE_MOCKS ? mockApi.appState() : api.GET('/api/app-state').then(ensure)),
  })
}

export function useCurrencies() {
  return useQuery({
    queryKey: qk.currencies,
    queryFn: () => (USE_MOCKS ? mockApi.currencies() : api.GET('/api/currencies').then(ensure)),
  })
}

export function useInstruments(assetClass?: AssetClass) {
  return useQuery({
    queryKey: qk.instruments(assetClass),
    queryFn: () =>
      USE_MOCKS
        ? mockApi.instruments(assetClass)
        : api.GET('/api/instruments', { params: { query: { asset_class: assetClass } } }).then(ensure),
  })
}

export function usePositions(opts: { assetClass?: AssetClass; includeArchived?: boolean } = {}) {
  return useQuery({
    queryKey: qk.positions(opts.assetClass, opts.includeArchived),
    queryFn: () =>
      USE_MOCKS
        ? mockApi.positions({ asset_class: opts.assetClass, include_archived: opts.includeArchived })
        : api
            .GET('/api/positions', {
              params: { query: { asset_class: opts.assetClass, include_archived: opts.includeArchived } },
            })
            .then(ensure),
  })
}

/** All snapshots with totals, newest first. */
export function useSnapshots() {
  return useQuery({
    queryKey: qk.snapshots,
    queryFn: () => (USE_MOCKS ? mockApi.snapshots() : api.GET('/api/snapshots').then(ensure)),
  })
}

export function useSnapshot(id: number | undefined) {
  return useQuery({
    queryKey: qk.snapshot(id ?? 0),
    enabled: id !== undefined,
    queryFn: () =>
      USE_MOCKS
        ? mockApi.snapshot(id!)
        : api.GET('/api/snapshots/{snapshot_id}', { params: { path: { snapshot_id: id! } } }).then(ensure),
  })
}

export function useFxRates(date: string | undefined) {
  return useQuery({
    queryKey: qk.fxRates(date ?? ''),
    enabled: date !== undefined,
    queryFn: () =>
      USE_MOCKS
        ? mockApi.fxRates(date!)
        : api.GET('/api/fx-rates', { params: { query: { date: date! } } }).then(ensure),
  })
}

/** One rate per snapshot date for converting the dashboard (never called for RUB). */
export function useFxSeries(ccy: string) {
  return useQuery({
    queryKey: qk.fxSeries(ccy),
    enabled: ccy !== 'RUB',
    queryFn: () => (USE_MOCKS ? mockApi.fxSeries(ccy) : api.GET('/api/fx-rates/series', { params: { query: { ccy } } }).then(ensure)),
  })
}

export function useAssetClassHistory() {
  return useQuery({
    queryKey: qk.historyByClass,
    queryFn: () => (USE_MOCKS ? mockApi.historyByAssetClass() : api.GET('/api/history/by-asset-class').then(ensure)),
  })
}

/** The investment portfolio over time (base currency), oldest first: weekly points plus manual monthly ones. */
export function useInvestHistory() {
  return useQuery({
    queryKey: qk.historyInvest,
    queryFn: () => (USE_MOCKS ? mockApi.historyInvestPortfolio() : api.GET('/api/history/invest-portfolio').then(ensure)),
  })
}

/** One query for both invest-by-asset hooks, so they share a cache entry and a request. */
const investByAssetOptions = queryOptions({
  queryKey: qk.historyInvestByAsset,
  queryFn: () => (USE_MOCKS ? mockApi.historyInvestByAsset() : api.GET('/api/history/invest-by-asset').then(ensure)),
})

/** The investment portfolio per asset for every position-level final week (base currency), oldest week first. */
export function useInvestByAsset() {
  return useQuery(investByAssetOptions)
}

/** The same data as the per-class history of the whole portfolio, for the invest portfolio only (the class cards run on it). Weeks without a rate are left out. */
export function useInvestClassHistory(hasRate: (date: string) => boolean = () => true) {
  const select = useCallback((h: S['InvestAssetHistory']) => investClassPoints(withRates(h, hasRate)), [hasRate])
  return useQuery({ ...investByAssetOptions, select })
}

// ---------------- mutations ----------------

function useInvalidating<TVars, TData>(fn: (vars: TVars) => Promise<TData>, keys: (readonly unknown[])[]) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    // Returning the promise keeps the mutation pending until fresh data has arrived.
    onSuccess: async () => {
      await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })))
    },
  })
}

/** Navigation state of the jump to the dashboard after demo removal: the check-in must not hold or commit anything for it. */
export const DEMO_REMOVED_STATE = { demoRemoved: true } as const
export function isDemoRemoval(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'demoRemoved' in state && state.demoRemoved === true
}

/**
 * Deletes the demo data. Afterwards the app goes to the dashboard (the old route is unmounted first, so nothing
 * refetches deleted data) and every query is reset, so no page keeps demo numbers. A refused removal re-reads the app state.
 */
export function useRemoveDemo() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: () => (USE_MOCKS ? mockApi.removeDemo() : api.DELETE('/api/demo').then(ensureOk)),
    onSuccess: async () => {
      // Drop the cached demo data first, so the dashboard that opens next cannot refetch weeks that no longer exist.
      qc.removeQueries()
      await navigate('/', { state: DEMO_REMOVED_STATE, flushSync: true })
      await qc.resetQueries()
      document.querySelector<HTMLElement>('main')?.focus()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void qc.invalidateQueries({ queryKey: qk.appState })
    },
  })
}

export function createSnapshot(body: S['SnapshotCreate']): Promise<S['SnapshotDetail']> {
  return USE_MOCKS ? mockApi.createSnapshot(body) : api.POST('/api/snapshots', { body }).then(ensure)
}

export function deleteSnapshot(id: number): Promise<void> {
  return USE_MOCKS
    ? mockApi.deleteSnapshot(id)
    : api.DELETE('/api/snapshots/{snapshot_id}', { params: { path: { snapshot_id: id } } }).then(ensureOk)
}

export function useCreateSnapshot() {
  return useInvalidating(createSnapshot, [qk.snapshots])
}

/** Deletes a new week's draft, or restores a reopened week to its last finalized state (the backend decides). */
export function useDeleteSnapshot() {
  return useInvalidating(deleteSnapshot, [qk.snapshots, qk.historyByClass, qk.historyInvest, qk.historyInvestByAsset, qk.plans])
}

/**
 * Deletes a final week for good. `onDeleted` runs right after the server confirmed, before anything reloads, so the
 * caller can leave the deleted week's page first; then the week's own query is dropped and everything derived from
 * snapshots (list, history series, invest series, plans, FX series) reloads. The mutation stays pending until then.
 */
export function useDeleteFinalSnapshot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { id: number; onDeleted?: () => void }) => {
      await deleteSnapshot(v.id)
      v.onDeleted?.()
      qc.removeQueries({ queryKey: qk.snapshot(v.id) })
      const keys = [qk.snapshots, qk.historyByClass, qk.historyInvest, qk.historyInvestByAsset, qk.plans, ['fx-series']]
      await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })))
    },
  })
}

export function useFinalizeSnapshot() {
  return useInvalidating(
    (id: number) =>
      USE_MOCKS
        ? mockApi.finalize(id)
        : api.POST('/api/snapshots/{snapshot_id}/finalize', { params: { path: { snapshot_id: id } } }).then(ensure),
    [qk.snapshots, qk.historyByClass, qk.historyInvest, qk.historyInvestByAsset, ['fx-series'], qk.plans],
  )
}

export function useReopenSnapshot() {
  return useInvalidating(
    (v: { id: number; reason: string }) =>
      USE_MOCKS
        ? mockApi.reopen(v.id, { reason: v.reason })
        : api
            .POST('/api/snapshots/{snapshot_id}/reopen', {
              params: { path: { snapshot_id: v.id } },
              body: { reason: v.reason },
            })
            .then(ensure),
    [qk.snapshots, qk.historyByClass, qk.historyInvest, qk.historyInvestByAsset, ['fx-series'], qk.plans],
  )
}

/** Plain async calls for the check-in autosave: the caller puts the returned detail into the query cache. */
export function upsertItems(id: number, items: S['SnapshotItemInput'][]): Promise<S['SnapshotDetail']> {
  return USE_MOCKS
    ? mockApi.upsertItems(id, items)
    : api
        .PUT('/api/snapshots/{snapshot_id}/items', { params: { path: { snapshot_id: id } }, body: items })
        .then(ensure)
}

/** Fills the draft's prices for its date. `positionIds` limits it to those rows (even typed ones); omitted = every eligible row. */
export function refreshPrices(id: number, positionIds?: number[]): Promise<S['PriceRefreshResult']> {
  const body: S['PriceRefreshRequest'] = positionIds ? { position_ids: positionIds } : {}
  return USE_MOCKS
    ? mockApi.refreshPrices(id, body)
    : api.POST('/api/snapshots/{snapshot_id}/prices/refresh', { params: { path: { snapshot_id: id } }, body }).then(ensure)
}

export function deleteItem(id: number, positionId: number): Promise<S['SnapshotDetail']> {
  return USE_MOCKS
    ? mockApi.deleteItem(id, positionId)
    : api
        .DELETE('/api/snapshots/{snapshot_id}/items/{position_id}', {
          params: { path: { snapshot_id: id, position_id: positionId } },
        })
        .then(ensure)
}

export function usePutFxRates() {
  return useInvalidating(
    (v: { date: string; rates: S['FxRateInput'][] }) =>
      USE_MOCKS
        ? mockApi.putFxRates(v.date, v.rates)
        : api.PUT('/api/fx-rates/{date}', { params: { path: { date: v.date } }, body: v.rates }).then(ensure),
    // The draft on that date is recomputed server side.
    [['fx-rates'], ['fx-series'], qk.snapshots],
  )
}

/** Fetches the official CBR rates for the date (all or nothing). A 502 means the CBR could not be reached and nothing changed. */
export function useRefreshFxRates() {
  return useInvalidating(
    (date: string) =>
      USE_MOCKS
        ? mockApi.refreshFxRates(date)
        : api.POST('/api/fx-rates/{date}/refresh', { params: { path: { date } } }).then(ensure),
    [['fx-rates'], ['fx-series'], qk.snapshots],
  )
}

export function useCreateInstrument() {
  return useInvalidating(
    (body: S['InstrumentCreate']) =>
      USE_MOCKS ? mockApi.createInstrument(body) : api.POST('/api/instruments', { body }).then(ensure),
    [['instruments']],
  )
}

/** `in_invest_portfolio` omitted (or null) = the server picks its class-dependent default. */
export function useCreatePosition() {
  return useInvalidating(
    (body: S['PositionCreate']) =>
      USE_MOCKS
        ? mockApi.createPosition(body)
        : api.POST('/api/positions', { body }).then(ensure),
    [['positions'], qk.snapshots, qk.plans],
  )
}

export function useUpdatePosition() {
  return useInvalidating(
    (v: { id: number; body: S['PositionUpdate'] }) =>
      USE_MOCKS
        ? mockApi.updatePosition(v.id, v.body)
        : api.PATCH('/api/positions/{position_id}', { params: { path: { position_id: v.id } }, body: v.body }).then(ensure),
    [['positions'], qk.snapshots, qk.plans, qk.historyInvestByAsset],
  )
}

/** Plain async calls: the check-in queue runs these in order and then refreshes the draft. */
export function updatePosition(id: number, body: S['PositionUpdate']): Promise<S['PositionRead']> {
  return USE_MOCKS
    ? mockApi.updatePosition(id, body)
    : api.PATCH('/api/positions/{position_id}', { params: { path: { position_id: id } }, body }).then(ensure)
}

export function updateInstrument(id: number, body: S['InstrumentUpdate']): Promise<S['InstrumentRead']> {
  return USE_MOCKS
    ? mockApi.updateInstrument(id, body)
    : api.PATCH('/api/instruments/{instrument_id}', { params: { path: { instrument_id: id } }, body }).then(ensure)
}

/** Renames (or merges) a bank on every position. 404 unknown bank, 409 when a position would collide on (name, bank, currency). */
export function renameInstitution(body: S['InstitutionRename']): Promise<S['InstitutionRenameResult']> {
  return USE_MOCKS ? mockApi.renameInstitution(body) : api.POST('/api/institutions/rename', { body }).then(ensure)
}

/** Changes a check-in draft's date (and note). 409 when the date is taken, not after the latest final, or the week is final or reopened. */
export function updateSnapshot(id: number, body: S['SnapshotUpdate']): Promise<S['SnapshotDetail']> {
  return USE_MOCKS
    ? mockApi.updateSnapshot(id, body)
    : api.PATCH('/api/snapshots/{snapshot_id}', { params: { path: { snapshot_id: id } }, body }).then(ensure)
}

export function getSnapshot(id: number): Promise<S['SnapshotDetail']> {
  return USE_MOCKS
    ? mockApi.snapshot(id)
    : api.GET('/api/snapshots/{snapshot_id}', { params: { path: { snapshot_id: id } } }).then(ensure)
}

/** Read-only: where this instrument's price can come from. Throws ApiError(502) when MOEX / CoinGecko is not answering. */
export function suggestPriceSource(body: S['PriceSourceSuggestionRequest']): Promise<S['PriceSourceSuggestion']> {
  return USE_MOCKS ? mockApi.suggestPriceSource(body) : api.POST('/api/instruments/price-source-suggestion', { body }).then(ensure)
}

/** A currency change on an instrument carries over to its positions and to the open draft. */
export function useUpdateInstrument() {
  return useInvalidating(
    (v: { id: number; body: S['InstrumentUpdate'] }) => updateInstrument(v.id, v.body),
    [['instruments'], ['positions'], qk.snapshots, qk.historyInvestByAsset],
  )
}

// ---------------- plan vs actual ----------------

/** All plans, oldest year first. */
export function usePlans() {
  return useQuery({
    queryKey: qk.plans,
    queryFn: () => (USE_MOCKS ? mockApi.plans() : api.GET('/api/plans').then(ensure)),
  })
}

export function usePlanVsActual(year: number | undefined) {
  return useQuery({
    queryKey: qk.planVsActual(year ?? 0),
    enabled: year !== undefined,
    queryFn: () =>
      USE_MOCKS
        ? mockApi.planVsActual(year!)
        : api.GET('/api/plans/{year}/plan-vs-actual', { params: { path: { year: year! } } }).then(ensure),
  })
}

/** Creates a plan or replaces its parameters; every plan query is refetched because the whole path moves. */
export function usePutPlan() {
  return useInvalidating(
    (v: { year: number; body: S['PlanParams'] }) =>
      USE_MOCKS
        ? mockApi.putPlan(v.year, v.body)
        : api.PUT('/api/plans/{year}', { params: { path: { year: v.year } }, body: v.body }).then(ensure),
    [qk.plans, qk.historyInvest],
  )
}

/**
 * Changes one field of a month. The API replaces a month as a whole, so the other two inputs are taken from the latest
 * cached year when the request starts; saves of one year run one after another (`scope`), so a quick second save sees
 * the first one's result instead of reverting it. The response is the recomputed year and goes straight into the cache.
 */
export function useSavePlanMonth(year: number) {
  const qc = useQueryClient()
  return useMutation({
    scope: { id: `plan-${year}` },
    mutationFn: async (v: { month: number; patch: Partial<S['PlanMonthUpdate']> }) => {
      const row = qc.getQueryData<S['PlanVsActual']>(qk.planVsActual(year))?.months.find((m) => m.month === v.month)
      if (!row) throw new Error('The plan is not loaded yet.')
      // The month's inputs before this save, from the same cache read as the body: a caller that wants to undo this change
      // puts exactly these back, so an earlier save still in flight is never reverted by it.
      const previous = monthInputs(row)
      const body: S['PlanMonthUpdate'] = { ...previous, ...v.patch }
      const data = await (USE_MOCKS
        ? mockApi.putPlanMonth(year, v.month, body)
        : api.PUT('/api/plans/{year}/months/{month}', { params: { path: { year, month: v.month } }, body }).then(ensure))
      return { data, previous }
    },
    onSuccess: async ({ data }) => {
      qc.setQueryData(qk.planVsActual(year), data)
      // January's yield of the next year depends on this year's December.
      await Promise.all([
        qc.invalidateQueries({ queryKey: qk.planVsActual(year + 1) }),
        // A manual portfolio_fact is a point of the invest-portfolio line.
        qc.invalidateQueries({ queryKey: qk.historyInvest }),
      ])
    },
  })
}

// ---------------- interest received: entries by category ----------------

export function useIncomeCategories() {
  return useQuery({
    queryKey: qk.incomeCategories,
    queryFn: () => (USE_MOCKS ? mockApi.incomeCategories() : api.GET('/api/income-categories').then(ensure)),
  })
}

/** Adds a category; the list is refetched. The created category comes back so the caller can select it. */
export function useCreateIncomeCategory() {
  return useInvalidating(
    (body: S['IncomeCategoryCreate']) =>
      USE_MOCKS ? mockApi.createIncomeCategory(body) : api.POST('/api/income-categories', { body }).then(ensure),
    [qk.incomeCategories],
  )
}

/** The payouts dated in a year, or in one month of it, by date. */
export function useInterestEntries(year: number, month?: number) {
  return useQuery({
    queryKey: qk.interestEntryList(year, month),
    queryFn: () =>
      USE_MOCKS
        ? mockApi.interestEntries(year, month)
        : api.GET('/api/interest-entries', { params: { query: { year, month } } }).then(ensure),
  })
}

/** The bank rate to prefill for a new entry in `ccy` dated `date`; an error (404) means there is nothing to suggest. */
export function useSuggestedRate(ccy: string | undefined, date: string | undefined) {
  return useQuery({
    queryKey: qk.suggestedRate(ccy ?? '', date ?? ''),
    enabled: Boolean(ccy && date),
    // A new date for the same currency keeps showing the last suggestion until the new one arrives (no empty flicker);
    // a rate for another currency is never shown for this one.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === 'suggested-rate' && previousQuery.queryKey[2] === ccy ? previous : undefined),
    queryFn: () =>
      USE_MOCKS
        ? mockApi.suggestedRate(ccy!, date!)
        : api.GET('/api/interest-entries/suggested-rate', { params: { query: { ccy: ccy!, date: date! } } }).then(ensure),
  })
}

export function useInterestSummary(year: number) {
  return useQuery({
    queryKey: qk.interestSummary(year),
    queryFn: () =>
      USE_MOCKS
        ? mockApi.interestSummary(year)
        : api.GET('/api/plans/{year}/interest-summary', { params: { path: { year } } }).then(ensure),
  })
}

/** What an entry change moves: the entry lists, the categories' counts, the plan rows and totals, the year summary. */
const AFTER_ENTRY_CHANGE = [qk.interestEntries, qk.incomeCategories, qk.plans]

export function useCreateInterestEntry() {
  return useInvalidating(
    (body: S['InterestEntryWrite']) =>
      USE_MOCKS ? mockApi.createInterestEntry(body) : api.POST('/api/interest-entries', { body }).then(ensure),
    AFTER_ENTRY_CHANGE,
  )
}

export function useUpdateInterestEntry() {
  return useInvalidating(
    (v: { id: number; body: S['InterestEntryWrite'] }) =>
      USE_MOCKS
        ? mockApi.updateInterestEntry(v.id, v.body)
        : api.PUT('/api/interest-entries/{entry_id}', { params: { path: { entry_id: v.id } }, body: v.body }).then(ensure),
    AFTER_ENTRY_CHANGE,
  )
}

export function useDeleteInterestEntry() {
  return useInvalidating(
    (id: number) =>
      USE_MOCKS
        ? mockApi.deleteInterestEntry(id)
        : api.DELETE('/api/interest-entries/{entry_id}', { params: { path: { entry_id: id } } }).then(ensureOk),
    AFTER_ENTRY_CHANGE,
  )
}
