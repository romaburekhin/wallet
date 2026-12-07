# Auto Prices (Phase 5) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the tech lead (main session) runs Task 0 and Task 7 itself and briefs `backend-dev` / `frontend-dev` agents for the others, each in its own worktree; `code-reviewer` reviews every branch; merge only on green `make test lint`.

**Goal:** A "Refresh prices" button in the weekly check-in that fills security and crypto prices for the week's date from MOEX, CoinGecko and Yahoo, never overwriting prices typed by hand.

**Architecture:** One provider interface (`app/providers/prices.py`) with three independent implementations (MOEX, CoinGecko, Yahoo) built in parallel; a refresh service in `app/services/prices.py` that picks eligible rows, reads a quote cache, calls providers, applies currency/face-value rules and writes rows with their origin; a thin route; UI on the Balances step.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, Postgres enums, httpx, pytest (recorded JSON fixtures, no network); React + TanStack Query + vitest.

**Spec:** `docs/superpowers/specs/2026-11-20-auto-prices-design.md`

## Global Constraints

- Money, quantities, prices, FX: `Decimal` / `NUMERIC`, never float; strings in JSON. A missing value is an error, never 0 or 1.
- Only tickers, ISINs, coin ids and dates are sent to providers. No API keys, no paid APIs.
- Tests never touch the network: provider tests parse recorded responses saved under `backend/tests/fixtures/prices/`; every number in fixtures and tests is made up.
- HTTP: `httpx`, timeout 10 s, one retry on 5xx/timeouts, none on 4xx (same style as `app/providers/cbr.py`).
- Routers stay thin; logic in `app/services/`. The API contract changes only in Task 0 (tech lead).
- Everything in the repo is in English; UI has no explanatory captions under cards.
- Final snapshots are never touched by a refresh; drafts only (409 otherwise).

## Review Focus

1. One provider down or timing out (e.g. Yahoo 429) while the others answer → the other sources still update; the affected rows report `failed` with the provider's message; the endpoint returns 200, never 500. Test in Task 1 (`test_refresh_one_provider_failing_keeps_others`).
2. A quote in a different currency than the instrument (TSPX instrument in RUB while MOEX's primary board trades in USD; TEUR instrument in EUR, quoted in RUB) → MOEX picks the board in the instrument's currency; RUB-only quote for a non-RUB instrument is converted with the row's `fx_rate`; any other mismatch fails the row. Never a RUB number stored as USD. Tests in Task 1 (conversion) and Task 2 (board choice).
3. Clicking Refresh while a typed price is still debouncing in the grid → the typed price is saved first (so it is `manual`) and survives the refresh. Test in Task 5 (`refresh flushes typed edits first`).
4. Week dated on a weekend/holiday, or today before the market close / a future date → the last quote on or before the date within a 14-day window; nothing in the window → `failed: no quote on or before <date>`. Tests in Tasks 2–4.
5. Amortizing bond (MOEX `FACEVALUE` smaller than the original face) or missing/zero `FACEVALUE` → price per bond uses MOEX's current `FACEVALUE`; missing/zero → `failed`, never a 0 price. Test in Task 2.

---

### Task 0: Contract (tech lead)

**Files:**
- Modify: `backend/app/schemas/enums.py` (add `PriceSource.YAHOO = "yahoo"`; new `PriceOrigin`, `PriceRefreshStatus`)
- Modify: `backend/app/schemas/snapshot.py` (`SnapshotItemRead.price_origin`, `.price_date`; new `PriceRefreshRequest`, `PriceRefreshRow`, `PriceRefreshResult`)
- Create: `backend/app/providers/prices.py` (interface only)
- Modify: `backend/app/api/snapshots.py` (route), `backend/app/api/deps.py` (`get_price_providers`, `PriceProvidersDep`)
- Create: `backend/app/services/prices.py` (stub `refresh_prices` raising `NotImplementedError` → route returns 501 until Task 1)
- Modify: `docs/api-contract.md`, `docs/data-model.md`; `make openapi`; fix frontend mocks/builders for the new required fields so `make test lint` stays green.

**Interfaces (Produces):**
- `PriceOrigin(StrEnum)`: `carried`, `manual`, `moex`, `coingecko`, `yahoo`, `face_value`.
- `PriceRefreshStatus(StrEnum)`: `updated`, `unchanged`, `skipped_manual`, `no_source`, `failed`.
- `SnapshotItemRead.price_origin: PriceOrigin | None`, `SnapshotItemRead.price_date: dt.date | None` (null for balance classes and legacy rows).
- `PriceRefreshRequest(BaseModel)`: `position_ids: list[int] | None = None` (None = all eligible rows; listed rows are refreshed even when `manual`).
- `PriceRefreshRow(BaseModel)`: `position_id: int`, `status: PriceRefreshStatus`, `source: PriceSource | None`, `price: Price | None`, `price_date: dt.date | None`, `message: str | None`.
- `PriceRefreshResult(BaseModel)`: `snapshot: SnapshotDetail`, `rows: list[PriceRefreshRow]`.
- Route: `POST /api/snapshots/{snapshot_id}/prices/refresh`, body `PriceRefreshRequest` (optional), → `PriceRefreshResult`; 404 unknown, 409 not a draft.
- `app/providers/prices.py`:
  - `@dataclass(frozen=True) PriceRequest(instrument_id: int, external_id: str, ccy: str, asset_class: AssetClass)`
  - `@dataclass(frozen=True) Quote(price: Decimal, ccy: str, price_date: dt.date, source: PriceSource, face_value: Decimal | None = None, at_face_value: bool = False)` — bonds: `price` is per bond in `ccy`; `at_face_value=True` when MOEX had no trade and the price is the face value.
  - `@dataclass(frozen=True) PriceError(message: str)`
  - `class PriceProvider(Protocol)`: `source: PriceSource`; `def fetch(self, requests: Sequence[PriceRequest], date: dt.date) -> dict[int, Quote | PriceError]` (keyed by `instrument_id`; every request gets an entry; never raises for a per-instrument problem; raises `PriceProviderUnavailable(message)` only when the whole source is down).
  - `class PriceProviderUnavailable(Exception)` (whole source down; carries a message).
  - `WINDOW_DAYS = 14`.
- `get_price_providers() -> Mapping[PriceSource, PriceProvider]` in `app/api/deps.py`; `PriceProvidersDep`.

- [ ] **Step 1:** Write the enums, schemas, interface, route, stub, deps; docstrings carry the rules from the spec (origins, eligibility, conversion, face-value fallback).
- [ ] **Step 2:** `VIRTUAL_ENV= make openapi`; add `price_origin: null, price_date: null` to frontend mock/test item builders. Expected: `make test lint` green.
- [ ] **Step 3:** Commit "Phase 5 contract: price refresh endpoint, price origins, provider interface"; push before briefing agents.

### Task 1: Core — data, rules, refresh service (backend-dev)

**Files:**
- Create: `backend/alembic/versions/<rev>_auto_prices.py`
- Modify: `backend/app/models/snapshot.py` (`SnapshotItem.price_origin`, `.price_date`), `backend/app/models/instrument.py` (new `InstrumentPrice` model, or a new `models/price.py`)
- Modify: `backend/app/services/checkin.py` (draft creation sets `carried`; upsert sets `manual` on price change), `backend/app/services/snapshot_views.py` (expose the two fields)
- Implement: `backend/app/services/prices.py`; wire `get_price_providers` to the three real providers once they exist (until merge: an empty mapping is acceptable; the tech lead wires them at integration)
- Test: `backend/tests/test_prices_service.py`, `backend/tests/test_prices_api.py`, additions to `backend/tests/test_checkin_rules.py`; `conftest.py` fixture `price_providers` with fake providers (like `fx_provider`).

**Interfaces:**
- Consumes: Task 0 types.
- Produces: `refresh_prices(session: Session, snapshot_id: int, providers: Mapping[PriceSource, PriceProvider], position_ids: Sequence[int] | None = None) -> list[PriceRefreshRow]`; table `instrument_prices(id, instrument_id FK, date, source price_source, price NUMERIC(24,8), ccy FK, price_date date, face_value NUMERIC(20,4) NULL, at_face_value bool, fetched_at timestamptz)`, unique `(instrument_id, date, source)`.

Migration details: `ALTER TYPE price_source ADD VALUE 'yahoo'` (outside a transaction block: use `op.get_context().autocommit_block()`); new enum `price_origin`; columns nullable; backfill priced rows of final snapshots → `manual`; rows of an open draft → `carried` when price equals the previous final week's price for that position, else `manual`; downgrade drops the columns, table and `price_origin` (leaving `yahoo` in `price_source` is acceptable — say so in the docstring).

Refresh rules (from the spec): eligible = draft rows of priced classes whose instrument `price_source != manual` and row `price_origin != manual` (or listed in `position_ids`); cache hit on `(instrument_id, snapshot.date, source)` skips the provider; quote `ccy == row.ccy` → use; quote in base (RUB) and row not RUB → `price = quote.price / row.fx_rate`, half-up to 8 places, message "converted from RUB at <rate>"; other mismatch → `failed`; `at_face_value` → origin `face_value`; bond quotes with `face_value` update `instruments.face_value`; value recomputed exactly as an upsert does (reuse the existing row-writing helper); same price as stored → `unchanged`.

- [ ] **Step 1: Failing tests** (fake providers, made-up numbers):
  - `test_draft_rows_start_carried` — new draft: priced rows `price_origin == "carried"`, balance rows `None`.
  - `test_price_change_marks_manual` / `test_qty_change_keeps_origin` / `test_same_price_keeps_origin`.
  - `test_refresh_updates_eligible_rows` — fake MOEX quote `Decimal("101.5")` → row price 101.5, origin `moex`, `price_date` from the quote, value = qty × price.
  - `test_refresh_skips_manual_and_no_source` — statuses `skipped_manual`, `no_source`; prices untouched.
  - `test_refresh_position_ids_overrides_manual` — listed manual row is refreshed.
  - `test_refresh_converts_rub_quote_with_row_fx_rate` — EUR row, `fx_rate 100`, RUB quote `"2500"` → price `"25.00000000"`, message mentions the rate.
  - `test_refresh_currency_mismatch_fails` — USD quote for a RUB row → `failed`, price untouched.
  - `test_refresh_face_value_fallback` — `at_face_value=True` → origin `face_value`; `face_value` copied to the instrument.
  - `test_refresh_one_provider_failing_keeps_others` — Yahoo raises `PriceProviderUnavailable`, CoinGecko answers → crypto `updated`, shares `failed` with the message; HTTP 200.
  - `test_refresh_uses_cache` — second refresh calls the fake provider zero times; statuses `unchanged`.
  - `test_refresh_final_snapshot_409`, `test_refresh_unknown_404`.
  - `test_migration_backfill` (alembic round-trip test already exists: extend it so upgrade/downgrade run).
- [ ] **Step 2:** Run `VIRTUAL_ENV= uv run pytest tests/test_prices_service.py tests/test_prices_api.py -q` → FAIL.
- [ ] **Step 3:** Implement migration, models, rules, `refresh_prices`, route body.
- [ ] **Step 4:** `VIRTUAL_ENV= make test lint` → green.
- [ ] **Step 5:** Commit.

### Task 2: MOEX provider (backend-dev, parallel with 3 and 4)

**Files:** Create `backend/app/providers/moex.py`; Test `backend/tests/test_moex_provider.py`; fixtures `backend/tests/fixtures/prices/moex_*.json` (shapes recorded from `iss.moex.com`, numbers replaced with made-up ones).

**Interfaces:** Consumes Task 0 interface. Produces `class MoexProvider` (`source = PriceSource.MOEX`, `__init__(self, client: httpx.Client | None = None, base_url: str = "https://iss.moex.com/iss")`), and `parse_history(payload: dict, date: dt.date, ccy: str, asset_class: AssetClass) -> Quote | PriceError` as a pure function for tests.

Rules: resolve boards via `/securities/{secid}.json` (`boards`: `boardid`, `market`, `currencyid`, `is_primary`); pick the board whose `currencyid` (MOEX uses `SUR` for RUB — map it) equals the instrument ccy, else the primary board (the core converts RUB). History: `/history/engines/stock/markets/{market}/boards/{board}/securities/{secid}.json?from=<date-14>&till=<date>`; last row with a non-null `LEGALCLOSEPRICE` (fallback `CLOSE`). Bonds: `price = close_pct × FACEVALUE / 100`, half-up to 8 places, `ccy` from `FACEUNIT`/`CURRENCYID`; no trade in the window but `FACEVALUE` known → `Quote(price=FACEVALUE, at_face_value=True)`.

- [ ] **Step 1: Failing tests:** `test_share_last_close_on_or_before_date` (weekend date → Friday row), `test_bond_price_from_percent_of_face` (`"98.5"` % × `"1000"` → `"985.00000000"`), `test_amortized_bond_uses_current_facevalue` (`"500"` face → `"492.50000000"`), `test_bond_without_trades_falls_back_to_face`, `test_missing_facevalue_is_error`, `test_board_chosen_by_currency` (USD primary board, instrument RUB → RUB board), `test_sur_maps_to_rub`, `test_nothing_in_window_is_error`, `test_http_500_retried_once_then_unavailable` (httpx `MockTransport`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `VIRTUAL_ENV= uv run pytest tests/test_moex_provider.py -q` + ruff → green. **Step 5:** Commit.

### Task 3: CoinGecko provider (backend-dev, parallel)

**Files:** Create `backend/app/providers/coingecko.py`; Test `backend/tests/test_coingecko_provider.py`; fixtures `coingecko_*.json`.

**Interfaces:** Produces `class CoinGeckoProvider` (`source = PriceSource.COINGECKO`, `__init__(self, client=None, base_url="https://api.coingecko.com/api/v3", pause_s: float = 2.5)`), `parse_history(payload: dict, date, ccy) -> Quote | PriceError`, and `list_coin_ids(client) -> set[str]` (`/coins/list`, used by Task 6).

Rules: `/coins/{id}/history?date=dd-mm-yyyy&localization=false` → `market_data.current_price[ccy.lower()]` as Decimal from the JSON text (parse with `parse_float=Decimal`), `price_date = date`; requests sequential with `pause_s` between them; HTTP 429 → wait and retry once, then `PriceError("rate limited")` for the rest; a date in the future → `PriceError`.

- [ ] Steps as in Task 2, tests: `test_price_in_usd_from_history`, `test_price_parsed_without_float` (`"0.000123456789"` stays exact), `test_missing_market_data_is_error` (coin without data that day), `test_unknown_coin_is_error` (404), `test_429_retry_then_error_for_rest`, `test_future_date_is_error`.

### Task 4: Yahoo provider (backend-dev, parallel)

**Files:** Create `backend/app/providers/yahoo.py`; Test `backend/tests/test_yahoo_provider.py`; fixtures `yahoo_*.json`.

**Interfaces:** Produces `class YahooProvider` (`source = PriceSource.YAHOO`, `__init__(self, client=None, base_url="https://query1.finance.yahoo.com/v8/finance/chart")`), `parse_chart(payload: dict, date, ccy) -> Quote | PriceError`.

Rules: `GET /{ticker}?period1=<unix(date-14)>&period2=<unix(date+1)>&interval=1d` with a browser-like `User-Agent`; `chart.result[0].timestamp` + `indicators.quote[0].close`; last non-null close whose exchange-local date (`meta.exchangeTimezoneName`) ≤ date; `meta.currency` must be reported as the quote ccy; parse JSON with `parse_float=Decimal`; round half-up to 8 places.

- [ ] Steps as in Task 2, tests: `test_last_close_on_or_before_date`, `test_null_closes_skipped` (holiday), `test_timezone_uses_exchange_local_date` (a 21:00 UTC bar is still that day in New York), `test_unknown_ticker_is_error` (`chart.error`), `test_currency_from_meta`, `test_429_is_unavailable`.

### Task 5: UI (frontend-dev)

**Files:**
- Modify: `frontend/src/api/hooks.ts` (`useRefreshPrices()` → `POST /api/snapshots/{id}/prices/refresh`, invalidates the snapshot/history/plan queries like a row upsert), `frontend/src/api/mocks/*` (mock refresh with made-up quotes; statuses of every kind)
- Modify: `frontend/src/features/checkin/BalancesStep.tsx` (button + summary), `BalancesGrid.tsx` (origin label under the price, "Use auto price" for manual rows), `useBalancesEditor.ts` (refresh runs through `runChange` so queued edits flush first)
- Modify: `frontend/src/features/positions/PositionForm.tsx` + `frontend/src/lib/labels.ts` (`yahoo` option; external id required unless manual), `PRICE_ORIGIN_LABEL` in `labels.ts`
- Test: `frontend/src/pages/CheckInPrices.test.tsx`, additions to `PositionForm` tests

**Interfaces:** Consumes Task 0 types (`PriceRefreshResult`, `PriceRefreshRow`, `PriceOrigin`).

Copy: button "Refresh prices"; running "Refreshing prices…"; summary "Updated N · kept M typed by hand · K without a source · F failed" (omit zero parts), followed by a list of failed and no-source rows as "<name> — <message>"; origin labels: `moex` "MOEX · <Mon D>", `coingecko` "CoinGecko · <Mon D>", `yahoo` "Yahoo · <Mon D>", `face_value` "face value", `carried` "last week", `manual` "manual"; manual rows get a "Use auto price" button (calls refresh with `position_ids: [id]`).

- [ ] **Step 1: Failing tests:** `refresh fills prices and shows the summary`, `refresh flushes typed edits first` (type a price, click Refresh before the debounce → the upsert happens before the refresh call and the row stays manual), `shows origin labels`, `use auto price refreshes one row`, `failed and no-source rows are listed`, `button disabled while saving and while running`, `instrument dialog requires an external id for non-manual sources` and offers Yahoo.
- [ ] **Step 2:** `npx vitest run src/pages/CheckInPrices.test.tsx` → FAIL. **Step 3:** Implement. **Step 4:** `npm run -s typecheck && npm run -s lint && npx vitest run` → green; 1280px check with a headless screenshot (grid must not scroll horizontally). **Step 5:** Commit.

### Task 6: Mapping script (backend-dev, after Tasks 2–3 merge)

**Files:** Create `scripts/map_price_sources.py`; Test `backend/tests/test_map_price_sources.py`.

**Interfaces:** Consumes `MoexProvider` (a `find_secid(isin_or_ticker) -> (secid, boards) | None` helper added in `moex.py` if Task 2 didn't), `list_coin_ids`. Produces CLI: `python scripts/map_price_sources.py [--apply]`; dry run prints one line per active instrument: `<ticker> <class> <ccy>: <current source/id> → <proposed source/id> (<reason>)` and a "stays manual" list.

Rules: crypto → verify each stored id is in `/coins/list`; LUNA → `terra-luna`; bonds with an ISIN found on MOEX → `moex` + SECID, and `face_value` from MOEX; RUB shares and funds by ticker on MOEX → `moex`; US shares (USD, not on MOEX) → `yahoo` + ticker; everything else unchanged. `--apply` writes in one transaction.

- [ ] Steps: failing tests with fake lookups (`test_proposals_per_class`, `test_luna_mapped_to_terra_luna`, `test_unknown_stays_manual`, `test_dry_run_writes_nothing`, `test_apply_is_one_transaction`); implement; green; commit.

### Task 7: Integration, live mapping, demo (tech lead)

- [ ] **Step 1:** Wire the three providers in `get_price_providers`; merge branches into an integration worktree; `make test lint` green.
- [ ] **Step 2:** On a copy of the live DB (`wallet_smoke`): run the mapping dry run, then `--apply`; create/refresh a draft with the real providers; compare a handful of prices with the exchanges by eye; screenshot the Balances step at 1280px.
- [ ] **Step 3:** Code review per branch (fan-out: one reviewer per provider branch, one for core, one for UI); fix loops; fix verification.
- [ ] **Step 4:** `make backup`; stop the backend container; squash-merge; clear `__pycache__`; start (runs the migration); show Roma the mapping dry-run list from the live DB; `--apply` only after Roma's OK.
- [ ] **Step 5:** Demo and retro (fan-out cost per agent).
