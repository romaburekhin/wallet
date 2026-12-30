# Data model

How Wallet stores money. Part 1 is for product review, in plain language. Part 2 is the table schema for the developer agents.

---

## Part 1. In plain language

A **position** is anything Roma owns or owes: a savings account, a block of shares at a broker, a deposit, some bitcoin on an exchange, money lent to a friend. Each position has a type (one of 9 classes), a currency, where it's held, and an "in investment portfolio" flag. Positions are never deleted. A closed account is archived: it disappears from the check-in but stays in the history.

An **instrument** is the security or coin itself: ticker, ISIN, currency, face value, and where its price comes from (MOEX, CoinGecko, or manual). The position "BABA @ Brokerage" points to the instrument BABA. The same security at two brokers means two positions sharing one instrument.

A **snapshot** is the state on one date (usually a Saturday). It holds **every** position: quantity, price, the FX rate on that day, and the resulting value in its currency and in rubles. A snapshot is self-contained: a year later you can see where a number came from without looking anywhere else. While the week is being filled in, the snapshot is a "draft". After "Finalize" it becomes final and can only be reopened, with the edit logged. There is only one snapshot per date.

**Totals are computed, not stored.** Net worth and the breakdowns by type and by currency are calculated from the snapshot's positions every time, so they can never drift from the data the way they did in MyWallet.

**Liabilities are stored negative**, the way the bank shows them: a credit card at −50,000 ₽. Net worth is then simply the sum of everything. The dashboard shows liabilities on a separate line. A position's class follows what the account is, not today's sign: a debt (an AR row with a negative balance, the credit card) is a liability, while an overdrawn bank card stays `bank_cash` and is highlighted in the check-in.

**FX rates** are stored by date. If a rate is missing, the app does **not** use 1.0; it says plainly "no USD rate for 2026-11-14". The base currency is the ruble.

A **plan** is the year's parameters (starting value, the 15% rate, a tax factor, the monthly contribution) plus per-month overrides when a month's contribution differs. Each month also shows the interest actually received, the sum of that month's payouts (coupons, dividends, deposit interest), each entered with a category and, for a foreign currency, the bank's rate; and, for months before the app, the actual portfolio value imported from the spreadsheet; later months take the actual value from the snapshots.

### How the spreadsheet history moves over

The old history (90 dates, 2024-09-22 → 2026-11-14) only has per-asset-type totals in the spreadsheet (`model` sheet, rows 63–70): shares, bond, funds, AR, Bank cash, Cash, Crypto, Deposit. Those become snapshots marked "from spreadsheet" with 8 lines, one per type, instead of positions. Charts by type are continuous from September 2024. There is no per-security history before the move, because the spreadsheet doesn't have one.

The current positions come from the `st_assets`, `shares`, `bonds`, `funds` and `crypto` sheets and become the first full snapshot (2026-11-14). It replaces the per-type line for that date: 89 per-type snapshots + 1 full snapshot.

Details:
- in the old history **AR is a single number**: what others owe Roma and what Roma owes are netted. Confirmed on the real data. The split into receivable and liability starts with the first full snapshot;
- row 71 (`Total`) is used only to check that the import matches to the kopeck. Rows 72–74 (`Bank Cash + Cash`, `Cash (SRD)`, `Investments`) are derived and not imported.

### Product review

Reviewed by Roma on 2026-11-14; all four answered "yes":
1. Nine types are enough: `bank_cash` (bank accounts), `cash`, `deposit`, `receivable` (owed to Roma), `liability` (Roma owes), `share`, `bond`, `fund`, `crypto`.
2. One snapshot per date; a final snapshot is edited only via "reopen".
3. Positions are never deleted, only archived.
4. Contributions and income are recorded as an amount and a date, not tied to a specific trade. (Superseded 2026-11-15: cash flows were removed.)

---

## Part 2. Schema (for development)

Conventions: money, quantities, prices and rates are `NUMERIC` (`Decimal` in Python). Enums are Postgres enums via SQLAlchemy `Enum(StrEnum)`; their values match `backend/app/schemas/enums.py`. Tables with an `id` use `BIGINT identity`. `created_at timestamptz default now()` wherever it is mentioned.

### Enums

| Enum | Values |
|---|---|
| `asset_class` | `bank_cash`, `cash`, `deposit`, `receivable`, `liability`, `share`, `bond`, `fund`, `crypto` |
| `price_source` | `moex`, `coingecko`, `yahoo`, `manual` |
| `price_origin` | `carried`, `manual`, `moex`, `coingecko`, `yahoo`, `face_value` |
| `fx_source` | `cbr`, `manual`, `legacy_import` |
| `snapshot_status` | `draft`, `final` |
| `snapshot_source` | `app`, `legacy_import` |

### Tables

**`currencies`**
| Column | Type | Notes |
|---|---|---|
| code | `CHAR(3)` PK | RUB, USD, EUR, CNY, GBP, CHF, CAD, RSD |
| name | text | |
| is_base | bool | exactly one row `true` (partial unique index) |

**`instruments`**
| Column | Type | Notes |
|---|---|---|
| id | bigint PK | |
| asset_class | asset_class | only `share`, `bond`, `fund`, `crypto` (check) |
| ticker | text | |
| isin | text null | |
| name | text | |
| ccy | FK currencies | |
| face_value | numeric(20,4) null | bond face value |
| price_source | price_source | default `manual` |
| external_id | text null | MOEX SECID, CoinGecko id (`bitcoin`) |
| maturity_date, put_date, call_date | date null | bonds only (check); the nearest put / call, from MOEX or typed by hand |
| dates_manual | boolean | default false; true = a price refresh leaves the dates alone |

Unique: `(ticker, ccy)`; `(price_source, external_id)` when external_id is not null.

**`positions`**
| Column | Type | Notes |
|---|---|---|
| id | bigint PK | |
| name | text | "Savings RUB", "BABA @ Brokerage" |
| asset_class | asset_class | |
| ccy | FK currencies | |
| institution | text null | "Everyday Bank", "Brokerage"… |
| instrument_id | FK instruments null | required for share/bond/fund/crypto, null otherwise (check) |
| counterparty | text null | for receivable/liability |
| in_invest_portfolio | bool | default for the position's rows in new check-ins; import default: all bonds, plus deposits and shares in RUB |
| is_active | bool | default true; false = archived |
| comment | text null | |
| maturity_date | date null | deposits only (check): when the deposit ends, typed by hand |
| return_pct | smallint | default 100, 0 to 100; receivables only (check: 100 for other classes): the expected chance of return |
| created_at | timestamptz | |

Unique: `(name, institution, ccy)`.

**`snapshots`**
| Column | Type | Notes |
|---|---|---|
| id | bigint PK | |
| date | date unique | one snapshot per date |
| status | snapshot_status | |
| source | snapshot_source | |
| note | text null | |
| created_at, finalized_at | timestamptz | finalized_at is null for drafts |

**`snapshot_items`**
| Column | Type | Notes |
|---|---|---|
| id | bigint PK | |
| snapshot_id | FK snapshots, on delete cascade | |
| position_id | FK positions null | null only for per-type items with `source = legacy_import` |
| asset_class | asset_class | copied from the position: the position's class may change, history does not |
| qty | numeric(24,8) null | securities and crypto; null for balances |
| price | numeric(24,8) null | price per unit in `ccy` |
| ccy | FK currencies | |
| fx_rate | numeric(20,8) > 0 | `ccy` → base rate on the snapshot date; 1 for the base currency |
| value_ccy | numeric(20,4) | `qty × price` for securities, otherwise the entered balance |
| return_pct | smallint | default 100, 0 to 100, 100 unless `receivable` (checks); copied from the position, frozen per week |
| value_base | numeric(20,4) | `value_ccy × fx_rate × return_pct / 100`, rounded half-up to the kopeck here and only here |
| in_invest_portfolio | bool | counts towards the investment portfolio this week; copied from the position (phase 4.1), false for legacy items |
| price_origin | price_origin null | phase 5: `carried`, `manual`, `moex`, `coingecko`, `yahoo`, `face_value`; null for balance classes |
| price_date | date null | phase 5: the quote's own trading day |

Unique: `(snapshot_id, position_id)`. Invariant: `liability` items have `value_ccy ≤ 0`. A negative balance in another class is allowed but highlighted in the check-in.

**`fx_rates`**
| Column | Type | Notes |
|---|---|---|
| id | bigint PK | |
| date | date | |
| ccy | FK currencies | |
| rate_to_base | numeric(20,8) > 0 | rubles per 1 unit |
| source | fx_source | |

Unique: `(date, ccy)`.


**`plans`** and **`plan_months`** (phase 4)
| Column | Type | Notes |
|---|---|---|
| plans.id | bigint PK | |
| plans.year | int unique | |
| plans.start_value | numeric(20,4) | |
| plans.annual_rate | numeric(8,6) | 0.15 |
| plans.tax_factor | numeric(8,6) | |
| plans.monthly_contribution | numeric(20,4) | default for every month |
| plan_months.plan_id, month | FK, 1–12 | unique `(plan_id, month)` |
| plan_months.contribution | numeric(20,4) null | overrides the month's contribution |
| plan_months.portfolio_fact | numeric(20,4) null | actual portfolio value typed in (imported from the spreadsheet for Mar–Oct 2026); null = from the snapshots |

**Interest received** (phase 6.1): a month's interest received is the sum of its entries, never stored (`plan_months.interest_fact` and `interest_formula` were moved into entries and dropped).

| Column | Type | Notes |
|---|---|---|
| income_categories.id | bigint PK | |
| income_categories.name | text | unique on `lower(name)`; user data, not an enum (no code branches on it) |
| income_categories.default_ccy | FK currencies | a new entry in the category starts in this currency |
| income_categories.created_at | timestamptz | |
| interest_entries.id | bigint PK | |
| interest_entries.date | date | the payout date; decides the plan month; indexed |
| interest_entries.category_id | FK income_categories, on delete restrict | |
| interest_entries.amount | numeric(20,4) | in `ccy`; may be negative or zero |
| interest_entries.ccy | FK currencies | |
| interest_entries.rate | numeric(20,8) null | the bank's rate, base units per unit of `ccy`; null iff `ccy` is the base currency; `> 0` |
| interest_entries.note | text null | for a month moved from the spreadsheet, the formula it was typed as |
| interest_entries.created_at | timestamptz | |

Seeded categories: Coupons (RUB), Dividends (RUB), CNY deposit (CNY), RUB deposit (RUB), Imported (RUB). The plan import writes column H as one "Imported" entry per month and skips months that have entries in other categories.

**`snapshot_revisions`** (phase 2): the log of reopened final snapshots.
| Column | Type | Notes |
|---|---|---|
| id | bigint PK | |
| snapshot_id | FK snapshots, on delete restrict (deleting a final snapshot removes its revisions first) | |
| reopened_at | timestamptz default now() | |
| reason | text | required |
| items_before | jsonb | the items as they were before reopening (Decimals as strings) |

At most one draft at a time: partial unique index on `snapshots(status) WHERE status = 'draft'`.

**Auto price cache** (phase 5): `instrument_prices(instrument_id, date, source, price, ccy, price_date, face_value, at_face_value, fetched_at)`, unique `(instrument_id, date, source)`; `date` is the snapshot date asked for, `price_date` the quote's trading day. `price_source` gains `yahoo`.

### Calculations (`app/services/`)

- `net_worth = Σ value_base` over the snapshot; `assets = Σ value_base where asset_class ≠ liability`; `liabilities = Σ value_base where asset_class = liability` (a negative number).
- Breakdowns by type and by currency group `snapshot_items` by `asset_class` / `ccy`.
- Missing rate → `MissingFxRate(ccy, date)` error. No defaults.

## app_state (phase 7)

One row (`id = 1`). `data_mode`: `fresh` (never used: empty and never seeded), `demo` (holds the generated demo data), `own` (the user's own data, or empty after the demo was removed); `demo_seeded_at` (timestamptz, null unless the demo is loaded). Only a `fresh` database with every data table empty is seeded (on backend start); only a `demo` one can be wiped (`DELETE /api/demo`). The migration sets `own` on any database that already holds data.
