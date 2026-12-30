# API contract

The machine-readable contract is [`openapi.json`](openapi.json), generated from the backend code (`make openapi`). This file explains the rules and lists what is planned.

## How the contract works

1. The contract lives in code: Pydantic models in `backend/app/schemas/` and route signatures in `backend/app/api/`.
2. `make openapi` writes `docs/openapi.json` and regenerates `frontend/src/api/schema.d.ts` from it.
3. Two automated checks keep everything in sync:
   - backend test `tests/test_contract.py` fails if the code changed but `openapi.json` was not regenerated;
   - CI fails if `schema.d.ts` doesn't match `openapi.json`.
4. Only the tech lead changes the contract. Dev agents propose changes in their reports.
5. Endpoints that are declared but not built yet return `501 Not Implemented`. The frontend builds against typed mocks until they are ready.

## Conventions

- Base path `/api`. JSON only. `operationId` = Python function name (`list_positions`).
- **Money, quantities, prices and FX rates are decimal strings** in responses (`"1234.5600"`). Requests accept numbers or strings. The frontend formats them and never does math on floats; totals come from the API.
- Values are signed as the bank shows them: liabilities are negative. `net_worth_base = assets_base + liabilities_base`.
- Dates are ISO `YYYY-MM-DD`. Currencies are ISO codes (`RUB`). The base currency is RUB.
- Errors use the FastAPI shape `{"detail": ...}`: 404 not found, 409 conflict (e.g. a snapshot for that date already exists, or editing a final snapshot), 422 validation, 501 not built yet.
- No hard deletes for positions: archive with `PATCH {"is_active": false}`.

## Phase 1 (in openapi.json now)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | liveness |
| GET | `/api/health/db` | DB reachable |
| GET | `/api/currencies` | currency list |
| GET | `/api/instruments?asset_class=` | instruments |
| POST | `/api/instruments` | create instrument |
| GET | `/api/instruments/{id}` | one instrument |
| GET | `/api/positions?asset_class=&include_archived=` | positions |
| POST | `/api/positions` | create position |
| GET | `/api/positions/{id}` | one position |
| PATCH | `/api/positions/{id}` | edit / archive |
| GET | `/api/snapshots` | all snapshots with totals, newest first |
| GET | `/api/snapshots/{id}` | snapshot with items and breakdowns by class and currency |

## Phase 2, weekly check-in (in openapi.json now)

| Method | Path | Purpose |
|---|---|---|
| PATCH | `/api/positions/{id}` | now also `asset_class` (reclassify from now on; history keeps its class) |
| POST | `/api/snapshots` | `{date, note?}` → draft copied from the latest final snapshot |
| DELETE | `/api/snapshots/{id}` | a new week's draft: deleted; a reopened week: edits discarded, restored as last finalized; a final snapshot: deleted for good with its rows and revision log (phase 4.4) |
| PUT | `/api/snapshots/{id}/items` | bulk upsert of check-in rows, keyed by `position_id` |
| DELETE | `/api/snapshots/{id}/items/{position_id}` | drop a position from a draft |
| POST | `/api/snapshots/{id}/finalize` | draft → final |
| POST | `/api/snapshots/{id}/reopen` | `{reason}` final → draft, logged in `snapshot_revisions` |
| GET | `/api/fx-rates?date=` | rates for exactly that date |
| PUT | `/api/fx-rates/{date}` | upsert manual rates; recomputes the draft on that date |

Rules of the check-in:
- **At most one draft at a time.** A new draft's date must be after the latest final snapshot. It starts as a copy of that snapshot; every active position gets an item (new ones start at zero). FX rates for the new date are copied from the latest known rates (source `manual`) unless rates for that date already exist.
- **Rows:** securities and crypto send `qty` + `price` (the server computes `value_ccy`); every other class sends `value_ccy`. The server computes `fx_rate` and `value_base`. Missing FX rate → 422, never 1.
- **Issues** (`SnapshotDetail.issues`) are computed on read and never block finalizing: `negative_balance`, `large_change` (vs the previous final snapshot; |Δ| ≥ 20% and ≥ ₽10,000 in base currency), `missing_position`, `archived_position`. `large_change` is a hint, not a problem: the UI highlights the row (check-in grid, Biggest changes) and lists only the other codes under Issues. Amounts in `message` are base currency with a symbol and thousands separators, rounded half-up to whole units: "-₽1,235", "+₽150,000 (₽0 to ₽150,000)" (phase 4.4; 4.3 had 2 decimals).
- `SnapshotDetail.previous_id` is the previous final snapshot by date, for week-over-week comparison.
- Edits on a final snapshot → 409; reopen it first.

## Phase 2.5, feedback from the first real check-in (in openapi.json now)

| Method | Path | Purpose |
|---|---|---|
| PATCH | `/api/positions/{id}` | now also `ccy` (non-securities; fixes a wrong currency label from now on) |
| PATCH | `/api/instruments/{id}` | edit name, ticker/ISIN, currency, price source; a currency change carries over to its positions |
| POST | `/api/fx-rates/{date}/refresh` | fetch official CBR rates for the date (all or nothing; 502 if the CBR fails) |
| GET | `/api/history/by-asset-class` | final snapshots oldest first, value per asset class, for the dynamics chart |

| GET | `/api/fx-rates/series?ccy=USD` | one rate per snapshot date (history backfilled from the CBR once) for showing the dashboard in USD/EUR/… |
| PATCH | `/api/snapshots/{id}` | change a check-in draft's date (rates fetched/copied for the new date, rows revalued) or note |

- A new week's FX rates come from the CBR; if the CBR is unreachable the latest known rates are copied. Creating a week never fails because of the network.
- Cash flows (`/api/cash-flows`, the `cash_flows` table) are removed: Roma doesn't want to track them.

## Phase 4, plan vs actual (in openapi.json now)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/plans` | all plans, oldest year first |
| GET | `/api/plans/{year}` | one year's plan parameters (404 if none) |
| PUT | `/api/plans/{year}` | create the plan or replace its parameters (start value, annual rate, tax factor, monthly contribution); month inputs are kept |
| DELETE | `/api/plans/{year}` | delete the plan and its month inputs |
| PUT | `/api/plans/{year}/months/{month}` | replace a month's inputs: contribution override and manual portfolio fact (null clears). Since phase 6.1 interest received is not an input: it is the sum of the month's interest entries; returns the recomputed year |
| GET | `/api/plans/{year}/plan-vs-actual` | 12 months of the planned path with the actual values, differences and annualised yield |

- Planned path, as in the spreadsheet: `start(1) = start_value`, `start(m) = end(m-1)`, `interest(m) = start(m) × annual_rate / 12 × tax_factor`, `end(m) = start(m) + contribution(m) + interest(m)`. Exact decimals; values rounded to 4 places only on output.
- The actual portfolio value of a month is the manual value if set, otherwise the sum of `value_base` of the positions flagged `in_invest_portfolio` in the last final snapshot dated in that month (`portfolio_fact_source` = `manual` | `snapshot`). Per-class spreadsheet weeks have no positions and give no value. Since phase 4.1 the flag is read from each week's rows (`snapshot_items.in_invest_portfolio`), so changing a position's flag does not rewrite past months.
- `annualized_yield = interest_fact / previous month's portfolio_fact × 12`; null when either is missing or the divisor is zero.

## Phase 4.1, invest portfolio per week (in openapi.json now)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/history/invest-portfolio` | the investment portfolio over time, oldest first: `{date, value_base, source}` |

- `SnapshotItemRead.in_invest_portfolio`: the flag is stored on each row. A check-in draft row copies it from the position when written and follows `PATCH /api/positions/{id}` with `in_invest_portfolio` while the draft is open, reopened weeks included (phase 4.4; discarding a reopened week restores its rows' flags but not the position's); final weeks keep theirs. The check-in toggles a position's flag through that PATCH.
- Invest-portfolio points: `snapshot` = a final week that has rows, all with a position (empty and per-class weeks are skipped), the sum of the flagged rows' `value_base`; `manual` = a plan month's `portfolio_fact`, dated at the month's last final snapshot (or the month's last day), replacing that month's weekly points.

## Phase 4.2, invest-portfolio dashboard (in openapi.json now)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/history/invest-by-asset` | the investment portfolio per asset for every position-level final week: `{assets: [{key, name, ticker, asset_class}], weeks: [{snapshot_id, date, assets: [{key, asset_class, value_base}]}]}` |

- An asset is an instrument (all its positions across institutions, by the position's current instrument) or a position without an instrument; `key` is `instrument:{id}` or `position:{id}`.
- Only rows flagged `in_invest_portfolio` in that week count. The weeks are every final week whose rows all have a position (the weeks behind the `snapshot` points of `/api/history/invest-portfolio`, kept even in a month where that endpoint shows a manual fact instead); per-class spreadsheet weeks and manual facts have no per-asset data.
- The dashboard's Invest mode derives class totals, weekly changes and breakdowns from this; its hero line keeps using `/api/history/invest-portfolio` (which also has the manual months).

## Phase 6.1, interest received as entries by category (in openapi.json now)

Spec: `docs/superpowers/specs/2026-11-29-interest-entries-design.md`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/income-categories` | all categories by name, with `entry_count` |
| POST | `/api/income-categories` | `{name, default_ccy}` → 201; 409 duplicate name (case-insensitive, trimmed); 422 unknown currency |
| GET | `/api/interest-entries?year=Y[&month=M]` | entries dated in the year (month), by date then id, with `category_name` and `value_base` |
| POST | `/api/interest-entries` | `{date, category_id, amount, ccy, rate, note}` → 201 |
| PUT | `/api/interest-entries/{id}` | full replace; 404 unknown |
| DELETE | `/api/interest-entries/{id}` | 204; 404 unknown |
| GET | `/api/interest-entries/suggested-rate?ccy=&date=` | `{rate, source: entry \| fx_rate}`: latest entry in `ccy` on or before `date`, else the stored FX rate on or before `date`, else the earliest later entry; 404 when none; 422 for the base currency |
| GET | `/api/plans/{year}/interest-summary` | `{year, rows: [{category_id, category_name, months[12], total}], month_totals[12], total}`; rows by total desc then name; null for an empty month; works without a plan |

- `value_base = amount × rate`, rounded half up to 4 places; `amount` for the base currency. 422: a foreign currency without a rate, a rate on the base currency, an unknown category or currency.
- `rate` is the bank's rate typed by the user (prefilled from `suggested-rate`), never a silent 1.
- `PlanMonthRow.interest_fact` = Σ `value_base` of the month's entries; null without entries, 0 when they sum to 0. `PlanMonthUpdate.interest_fact`, `.interest_formula` and `PlanMonthRow.interest_formula` are removed.

## Planned (added to the contract at the start of each phase)

**Phase 3, dashboard and history**
- `GET /api/dashboard?ccy=RUB|USD|EUR`: net worth, deltas (week / month / YTD), breakdowns
- `GET /api/history/by-asset-class?ccy=`: series for the stacked area chart
- `GET /api/snapshots/compare?a=&b=`
- `GET /api/positions/{id}/history`: per-position series (date, qty, price, value_ccy, value_base) for the position card; starts at the first full snapshot (2026-11-14)

**Phase 5, auto prices** (design: `docs/superpowers/specs/2026-11-20-auto-prices-design.md`)

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/snapshots/{id}/prices/refresh` | body `{position_ids?}`; fills the draft's priced rows for its date from MOEX / CoinGecko / Yahoo → `PriceRefreshResult {snapshot, rows}`; 404 unknown, 409 not a draft |

- `SnapshotItemRead.price_origin` (`carried` / `manual` / `moex` / `coingecko` / `yahoo` / `face_value`) and `price_date`. A draft starts `carried`; an upsert that **changes the price** sets `manual` (quantity-only changes keep the origin); a refresh skips `manual` rows and instruments with `price_source = manual` unless the row is listed in `position_ids`.
- Currency: a quote must be in the row's currency; a RUB quote for a non-RUB row is converted with the row's `fx_rate`; any other mismatch fails the row. MOEX picks the board trading in the instrument's currency.
- Bonds: price per bond = MOEX % of face × `FACEVALUE` / 100 (clean, no accrued interest); a listed bond with no trade in 14 days → its MOEX face value (`face_value`). Bonds MOEX doesn't know stay manual.
- `price_source` gains `yahoo` (US shares, `external_id` = ticker). A non-manual source needs an `external_id`.
- Per-row failures keep the stored price and are reported; one source down never fails the request.


**Phase 5.2, check-in polish**

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/institutions/rename` | `{from_name, to_name}` → `{updated}`; renames (or merges) a bank on every position; 404 unknown bank, 409 if a position would collide on (name, institution, ccy) |
| POST | `/api/instruments/price-source-suggestion` | `{asset_class, ticker, isin?, ccy, external_id?}` → `{price_source, external_id, face_value?, reason}`; read-only, applies the phase 5 mapping rules (USD shares → yahoo, never MOEX); 502 if MOEX/CoinGecko is down |

- One instrument may be held on several positions (the same bond on two accounts): link a position to an existing instrument with `PATCH /api/positions/{id}` `{instrument_id}`.

**Bond dates** (2026-12-28)

- `InstrumentRead` gains `maturity_date`, `put_date`, `call_date`, `dates_manual` and the computed `next_date` + `next_date_kind` (`maturity` / `put` / `call`): the earliest date not yet passed, or a past maturity for a redeemed bond.
- `POST /api/snapshots/{id}/prices/refresh` also updates the dates of every MOEX-priced bond among the rows it covers, including rows with a hand-typed price, unless `dates_manual`. A bond MOEX no longer returns keeps its stored dates; a failure to get dates never fails the refresh or a row.
- `PATCH /api/instruments/{id}` with any date sets `dates_manual`; `dates_manual: false` returns the bond to MOEX dates.
- MOEX dates are cleared when a PATCH points the bond at another security (a different external id or another automatic source); switching it to a manual price keeps them.

**Deposit maturity date** (2026-12-29)

- `PositionRead`, `PositionCreate` and `PositionUpdate` gain `maturity_date` (date or null), typed by hand, for class `deposit` only: 422 for a non-null date on any other class.
- `PATCH /api/positions/{id}` with `maturity_date: null` clears it; reclassifying a deposit to another class clears it too. Any calendar date is accepted, past ones included.
- For bonds the dates stay on the instrument (above); `PositionRead.maturity_date` is null for them.

**Chance of return on receivables** (2026-12-30)

- `return_pct` (whole percent, 0 to 100, default 100) on `PositionRead`, `PositionCreate`, `PositionUpdate` and `SnapshotItemRead`. Only class `receivable` may differ from 100: 422 otherwise.
- `value_base` = `value_ccy` × `fx_rate` × `return_pct` / 100, rounded once, half-up, to the kopeck. `value_ccy` stays the full amount owed. Net worth, class totals, history, issues and the investment portfolio follow `value_base`; `by_currency.value_ccy` counts receivables with their share as well.
- The share is stored on each week's row. A new row copies it from the position; a check-in draft row follows the position; a reopened week's row keeps its own on a balance edit. `PATCH /api/positions/{id}` with `return_pct`, when the position ends up a receivable, also writes it to the open draft's receivable row and revalues it, reopened weeks included, even when the position already had that value. Final weeks never change.
- Reclassifying a receivable sets the position back to 100, and its check-in draft row too when the row changes class with it. Discarding a reopened week restores the logged share (100 for revisions logged before the field existed).

## Phase 7, demo data (in openapi.json now)

Spec: `docs/superpowers/specs/2026-12-07-public-release-design.md`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/app-state` | `{data_mode, demo_seeded_at}`; `data_mode` is `fresh` (never used, empty, never seeded), `demo` (holds the generated demo) or `own` (the user's own data, or empty after the demo was removed) |
| DELETE | `/api/demo` | 204; deletes all data (snapshots, positions, instruments and prices, FX rates, plans, interest entries; income categories back to the seeded five; currencies kept) and sets `own` with `demo_seeded_at` null. 409 `{"detail": "There is no demo data to remove."}` unless the mode is `demo` |

- A database is seeded with demo data only on backend start, only in mode `fresh` and only when every data table is empty (a `fresh` database that holds any data is switched to `own` instead) (`python -m app.demo seed-if-fresh`; off with `WALLET_DEMO_AUTOSEED=0`). The migration that adds the mode sets `own` on any database that already has data.
