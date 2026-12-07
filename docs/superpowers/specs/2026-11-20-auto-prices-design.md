# Phase 5: auto prices — design

Status: draft for Roma's approval (2026-11-20).

## Intent and why

Every week Roma retypes the prices of crypto and US shares in the check-in, and wants bonds valued at their real market price instead of the face value most of them carry today (1,000). Phase 5 lets the check-in fetch those prices with one click, so the weekly routine shrinks to "click, glance, fix the odd one". Manual input stays as the fallback and always wins.

Success: in a normal week Roma clicks **Refresh prices** on the Balances step, every instrument with a source gets a price for the week's date, and only the few without a source (or whose source failed) need typing.

## Goals

1. Crypto: price in USD from CoinGecko for the check-in date.
2. US shares (UAL, BA, BABA, …): exchange close (NYSE/NASDAQ) in USD from Yahoo Finance for the last trading day on or before the check-in date.
3. Bonds: market ("clean", without accrued interest) price from MOEX ISS for the last trading day on or before the date, converted from % of face to a price per bond in the bond's currency. If a MOEX-listed bond has no trade in the window, it is valued at its face value (as reported by MOEX). Bonds MOEX doesn't know (the foreign ones and those without an ISIN) stay `manual`: Refresh skips them and Roma keeps typing their price (Roma's decision, 2026-11-20).
4. MOEX shares (GAZP, VTBR) and T-Bank funds (TSPX, TUSD, TEUR, TEUS, TFNX): last close from MOEX, same rule.
5. A price Roma typed by hand in this week is never overwritten by a refresh.
6. Each price shows where it came from (MOEX, CoinGecko, Yahoo, face value, carried from last week, manual) and for which quote date.
7. Instruments can be given a price source and an external id in the existing instrument edit dialog; a one-off mapping run fills them for the current instruments.

## Non-goals

- No automatic or scheduled fetching (no background job, no fetch on draft creation).
- No accrued coupon interest (NKD) in bond prices.
- No T-Bank prices for blocked foreign shares; exchange quotes only.
- No change to FX rates (CBR refresh stays as is, on the Rates step).
- No backfill of prices into past final weeks.
- No paid APIs, no API keys.

## Anti-goals (a failure even if it "works")

- A refresh silently overwrites a price Roma typed.
- A price in the wrong currency or the wrong unit (bond % of face stored as a price; RUB quote stored for a USD instrument).
- A refresh changes a final (or reopened-and-not-touched) week without Roma clicking the button in that week.
- Float arithmetic anywhere in prices; a missing quote silently becomes 0 or 1.
- Personal data sent to a price provider (only tickers, ISINs, coin ids and dates go out).

## Constraints

- Money/price rules from CLAUDE.md: Decimal / NUMERIC, strings in JSON, never float; a missing value is an error, never a default.
- Snapshots stay self-contained: the row keeps its price; where it came from is stored on the row.
- Tests never hit the network: providers are tested against recorded response fixtures (made-up numbers).
- Sources reachable from Roma's machine (checked 2026-11-20): MOEX ISS and CoinGecko (no key), Yahoo chart API `query1.finance.yahoo.com/v8/finance/chart/{ticker}` (no key, unofficial). Stooq is behind a bot check and is not used.
- Free CoinGecko is rate-limited (roughly 5–15 calls/min): fetch the 8 coins sequentially with a small delay or use a batch endpoint where it exists; Yahoo: 8 tickers, one call each.

## Approaches considered

- **A. "Refresh prices" button on the Balances step (chosen by Roma).** The draft starts with last week's prices; the button fetches prices for the week's date for every instrument with a source and skips prices typed by hand this week. Predictable, nothing changes without a click, mirrors the CBR rates refresh Roma already uses.
- B. Fetch automatically when a week is created, plus the button. Fresher by default, but creating a week depends on the network and backdated weeks could change unexpectedly.
- C. Scheduled background refresh (e.g. Friday evening). Needs an always-running process; overkill for a laptop app.

US shares source: **Yahoo chart API** (no key) chosen over Finnhub/Twelve Data (official but need Roma to register for a key). The provider sits behind the common interface, so swapping later touches one file.

## Design (decided)

### Data

- `price_source` enum gains `yahoo`. `instruments.external_id` holds the provider's id: MOEX SECID (bonds: usually the ISIN), CoinGecko coin id, Yahoo ticker.
- New `snapshot_items.price_origin` (nullable enum; null for non-priced classes and legacy rows): `carried` (copied from last week when the draft was created), `manual` (typed this week), `moex`, `coingecko`, `yahoo`, `face_value`. Plus `snapshot_items.price_date` (date, nullable): the quote's own date (e.g. Friday for a Saturday check-in). Existing rows: priced rows of final weeks backfill to `manual` (a refresh on a reopened past week therefore skips them unless Roma uses "use auto price" per row). Rows of an open draft backfill to `carried` when their price equals the previous final week's, else `manual`, so prices already typed in that draft are protected. (Tech lead's call.)
- New `instrument_prices(instrument_id, date, price, ccy, source, fetched_at)`, unique `(instrument_id, date, source)`: a cache of fetched quotes, so refreshing twice in a week does not call the providers again for the same date. (Already sketched in `docs/data-model.md`.)
- Bonds: MOEX gives the face value per bond (`FACEVALUE`, which shrinks for amortizing bonds) and the price in % of face. Price per bond = pct × facevalue / 100, rounded half-up to the price scale. The instrument's `face_value` is updated from MOEX when MOEX reports it (so the face-value fallback works next time).

### Rules

- Draft creation: priced rows copy last week's price with `price_origin = carried` (and last week's `price_date`).
- A row becomes `manual` only when its **price changes** in an upsert (server compares with the stored price). Changing just the quantity (a buy or a sell) keeps the origin, so the row still auto-updates. Retyping the same price keeps the origin too. (Tech lead's call: the editor always sends qty and price together.)
- `POST /api/snapshots/{id}/prices/refresh` (drafts only; 409 otherwise): for each priced row whose instrument has `price_source ≠ manual` and whose `price_origin ≠ manual`: get a quote for the snapshot date (cache first, then provider), set price, `price_origin`, `price_date`, recompute value. A MOEX-listed bond with no trade in the window falls back to its MOEX face value (`face_value`). Rows whose instrument is `manual` (no source), or whose price was typed by hand, are skipped. Provider failures are per row, never all-or-nothing: the row keeps its price and is reported. Response: the snapshot detail plus a per-row report `{position_id, status: updated|unchanged|skipped_manual|no_source|failed, source, price, price_date, message}`.
- Quote currency should equal the instrument's currency. MOEX lists some securities on several boards in different currencies: the provider picks the board trading in the instrument's currency. If the only quote is in the base currency (RUB) and the instrument is in another currency (e.g. TEUR held as EUR), the price is converted with the snapshot's own FX rate for that currency on that date (the one already on the row), half-up to the price scale, and the report says so. Any other mismatch fails the row with a clear message. (Tech lead's call, checked on MOEX 2026-11-20: TEUR/TUSD trade in RUB, TSPX's primary board is in USD.)
- "Use auto price" on a manual row refreshes just that row right away (`POST …/prices/refresh` with `position_ids`), so the label never claims "last week" for a typed price. (Tech lead's call.)
- The refresh never touches final weeks; on a reopened week it works like on any draft (Roma's click).

### API (contract owned by the tech lead)

- `POST /api/snapshots/{id}/prices/refresh` with optional body `{position_ids?: int[]}` (all eligible rows when omitted; listed rows are refreshed even if `manual`) → `PriceRefreshResult {snapshot: SnapshotDetail, rows: PriceRefreshRow[]}`.
- `SnapshotItemRead` gains `price_origin` and `price_date`.
- `SnapshotItemInput` is unchanged; the server derives `manual` from a price change.
- Instruments PATCH/POST already carry `price_source` and `external_id`; `yahoo` becomes a valid value. Validation: `external_id` required when `price_source ≠ manual`.

### Providers

One interface in `backend/app/providers/prices.py`: `fetch(requests: list[PriceRequest], date) -> dict[instrument_id, Quote | PriceError]`, where `Quote = {price: Decimal, ccy, price_date, source, face_value: Decimal | None}`. Three implementations, independent of each other: `moex.py`, `coingecko.py`, `yahoo.py`. Timeouts (10 s), one retry on 5xx, no retries on 4xx.

- MOEX: history endpoint for the board the security trades on (shares TQBR, funds TQTF, bonds TQCB/TQOB/…; resolve the primary board via `/iss/securities/{secid}.json`), last `CLOSE`/`LEGALCLOSEPRICE` on or before the date within a 14-day window; bonds also `FACEVALUE` and `FACEUNIT`/`CURRENCYID`.
- CoinGecko: `/coins/{id}/history?date=dd-mm-yyyy` → `market_data.current_price.usd` (the 00:00 UTC price of that day).
- Yahoo: `/v8/finance/chart/{ticker}?period1&period2&interval=1d` → last close on or before the date (exchange timezone).

### UI

- Balances step: a **Refresh prices** button next to Add position (disabled while edits are saving). After a run, a summary line: "Updated 38 · kept 6 typed by hand · 3 without a source · 1 failed", with the failed and no-source rows listed (name + reason).
- Price cell: a small muted origin label under or next to the price ("MOEX · Nov 19", "CoinGecko", "Yahoo · Nov 19", "face value", "last week", "manual"); a manual row offers "use auto price" in its tooltip/menu.
- Instrument edit dialog: Price source select (manual, MOEX, CoinGecko, Yahoo) and External id field, with the rule that a non-manual source needs an id.

### One-off mapping

A script (`scripts/map_price_sources.py`, dry run by default, `--apply` to write) proposes sources for current instruments: crypto: every stored CoinGecko id is verified against CoinGecko's coin list, and LUNA becomes `terra-luna` (Terra Classic / LUNC — Roma's answer, 2026-11-20); bonds with an ISIN found on MOEX → `moex` + SECID, and `instruments.face_value` filled from MOEX; GAZP/VTBR and the five T-Bank funds → `moex` + SECID; US shares → `yahoo` + ticker; anything not found stays `manual` and is listed. The tech lead runs it on the live DB after a backup and shows Roma the list before `--apply`.

## Left to the builder

- Exact MOEX board/column choice per instrument type, within the rule above; the history window size.
- Cache invalidation details (a manual "force refetch" is not needed).
- How the refresh report is laid out, within the summary + list described.
- Agent split: providers are three independent agents (fan-out) against the interface; the core (migration, models, refresh service, API) one backend agent; the UI one frontend agent.

## Amendment 2026-11-23: live price for a check-in dated today

Roma now does a check-in every day, and a check-in dated today showed the previous trading day's close (on a Monday, Friday's close for US shares while the market was trading). Roma's decision: for a requested date on or after today (Moscow date, `moscow_today()`), the quote is the **current price**; past dates keep the rule above.

- Yahoo: today's bar is used even while the session is open (its `close` is the live price); `price_date` is that bar's exchange-local date.
- MOEX: for today, the close of today's daily candle (`candles.json`, `interval=24`, `from`=`till`=today) on the instrument's board is the live price. The candle counts only when its `begin` date is today and its `close` and `volume` are positive (today's candle exists only when there were trades); bonds as close % × FACEVALUE / 100, with face and currency from the board's `securities` block. Otherwise the history close (and the bond face-value fallback) as before. The first draft of this amendment used `marketdata.LAST` with `SYSTIME`; `SYSTIME` is the server's wall clock, not the trade time, so it could pass off yesterday's last trade as today's (caught in review). If the live endpoint is down (5xx, 429, timeout), the rest of the batch skips the live attempt and goes straight to history.
- CoinGecko already used the current price for today; unchanged.
- Live quotes are never cached: the cache holds only dates before yesterday (Moscow), since a quote for today or yesterday can still change (a close not settled yet, a source day that differs from the Moscow day). A day's value therefore depends on when Refresh is clicked; the week keeps the prices it had at finalize.
