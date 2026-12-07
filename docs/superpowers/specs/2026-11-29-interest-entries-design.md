# Interest received as entries by category

Status: draft for Roma's approval, 2026-11-29. Builder check done; its three questions are settled
in the document as the tech lead's calls (zero facts, prefilled rate by date, plan re-import).

## Why

On the Plan page, a month's "Interest received" is one number, typed as a growing formula such as
`=1000+50*11.5+30*11.5+200`. Roma updates it every day or week: each coupon, dividend or deposit
payout is appended by hand, foreign-currency payouts multiplied by the bank's rate. This is tedious and
error-prone, and the formula does not say where the money came from.

Roma wants two things:

1. Clicking a month opens a table of that month's payouts: category (a dropdown he can extend) and
   value. The month's total is the sum.
2. A yearly summary by category: how much coupons, dividends, the CNY deposit and so on brought in
   each month and over the year.

## Goals

- A payout ("entry") is one row: date, category, amount, currency, rate (for a foreign currency), value
  in RUB.
- Categories are user data: Coupons, Dividends, CNY deposit, RUB deposit to start, more added from the
  dropdown. Each category has a default currency (picking "CNY deposit" sets CNY).
- The rate of a foreign entry is the **bank's** rate, typed by Roma. It is prefilled with the last
  rate he used for that currency, so most of the time it is already right.
- A month's interest received = the sum of its entries' RUB values. Everything that uses it today
  (diff vs plan, annualized yield, year totals) keeps working on that sum.
- A year summary under the plan table: categories × months, with row and column totals.
- Existing months keep their totals: each becomes one entry in an "Imported" category.

## Non-goals (for now)

- Renaming, merging or deleting categories (a category with no entries may be deleted later; not now).
- Charts by category, dashboard cards.
- Splitting the imported months into categories automatically (Roma may do it by hand).
- Entries tied to a position or instrument.

## Anti-goals

- Two sources of truth for a month's total. The total is never stored; it is always the sum of
  entries.
- A missing rate silently treated as 1. A foreign entry without a rate is rejected (project rule).
- Real figures in the repo: tests, mocks and docs use made-up numbers only.

## Constraints

- Decimal / NUMERIC everywhere, strings in JSON (project rule).
- Categories are a table, not an enum. The project rule "categories are enums" is about fixed
  vocabularies the code branches on (asset classes, sources); income categories are free user data
  that no code branches on. This is a deliberate, documented exception.
- The plan import (`scripts/import_plans.py`, `app/importers/plans.py`) still works: a re-import
  replaces the month's "Imported" entry and never touches other entries.
- The API contract changes only via the tech lead (`make openapi`).
- `make backup` before the migration is applied to the live DB.

## Approaches considered

1. **Entries and categories tables; the month total computed from entries (chosen).** Same pattern
   as snapshots: rows stored, totals computed. One source of truth; the year summary is a simple
   group-by.
2. Keep `plan_months.interest_fact` as a stored total, updated whenever an entry changes. Rejected:
   two numbers that can disagree, against the "totals are computed" rule.
3. Store the entries as JSON on `plan_months`. Rejected: the year summary and category lookups
   become JSON queries, and a category rename would mean rewriting JSON.

Roma handed over the how ("всё ок, делай"); approach 1 is the tech lead's call.

## Design

### Data

`income_categories`

| column | type | notes |
|---|---|---|
| id | bigint identity | |
| name | text, unique (case-insensitive) | "Coupons" |
| default_ccy | char(3) FK currencies | RUB for most |
| created_at | timestamptz | |

Seeded by the migration: Coupons (RUB), Dividends (RUB), CNY deposit (CNY), RUB deposit (RUB),
Imported (RUB). "Imported" is an ordinary category.

`interest_entries`

| column | type | notes |
|---|---|---|
| id | bigint identity | |
| date | date | the payout date; its year and month decide which plan month it counts in |
| category_id | FK income_categories, restrict | |
| amount | numeric(20,4) | in `ccy`; may be negative (a correction) or zero (an imported month whose fact was 0) |
| ccy | char(3) FK currencies | |
| rate | numeric(20,8), null | RUB per unit; null if and only if `ccy` is the base currency |
| note | text, null | the old formula for imported rows; free text otherwise |
| created_at | timestamptz | |

`value_base = amount × rate` (or `amount` for RUB), rounded to 4 places, computed on read.

A month's interest received is the sum of its entries' `value_base`: **null when the month has no
entries**, 0 when it has entries that sum to 0 (tech lead's call: this keeps today's meaning of a typed
0, i.e. a diff of minus the plan and a 0% yield).

Entries do not belong to a plan: they exist by date. The Plan page for year Y shows entries dated in Y.
A year without a plan has entries but no plan page (no change from today).

`plan_months.interest_fact` and `interest_formula` are removed after the migration has moved them into
entries (see Migration).

### Prefilled rate

For a new foreign entry, the rate field is prefilled with, in order:

1. the rate of the latest entry in that currency **dated on or before the entry's date** (by date,
   then id), so backfilling an old month does not pick up a newer bank rate;
2. otherwise the stored FX rate (`fx_rates`) for that currency on or before the entry date;
3. otherwise the rate of the earliest entry in that currency after the date;
4. otherwise empty, and the entry cannot be saved until a rate is typed.

(Tech lead's call, after the builder check.)

No network calls. The server returns this as a suggestion (endpoint below); the client fills the field.

### API (tech lead fixes the exact schemas)

- `GET /api/income-categories` → list (id, name, default_ccy, entry_count).
- `POST /api/income-categories` {name, default_ccy} → 201; 409 on a duplicate name (case-insensitive).
- `GET /api/interest-entries?year=Y[&month=M]` → entries with category name and `value_base`, date
  ascending.
- `POST /api/interest-entries`, `PUT /api/interest-entries/{id}`, `DELETE /api/interest-entries/{id}`.
  422: a foreign currency without a rate, a rate that is not positive, a rate on RUB, an unknown
  category or currency.
- `GET /api/interest-entries/suggested-rate?ccy=CNY&date=YYYY-MM-DD` → {rate, source:
  "entry" | "fx_rate"} or 404.
- `GET /api/plans/{year}/interest-summary` → categories × 12 months of `value_base` sums, row totals,
  month totals, year total. Only categories with entries in that year.
- `PlanMonthUpdate` loses `interest_fact` and `interest_formula`. `PlanMonthRow.interest_fact` stays
  (now the sum of entries, null when the month has none); `interest_formula` is removed. The
  plan-vs-actual totals and yields are computed as today, from that sum.

### Migration

1. Create both tables and seed the categories.
2. For each `plan_months` row with `interest_fact` (0 included): insert one entry dated the last day of that month,
   category Imported, amount = `interest_fact`, RUB, note = `interest_formula` (if any).
3. Drop `plan_months.interest_fact` and `interest_formula`. A `plan_months` row left with no inputs is
   deleted (the existing "a row exists only while an input is set" rule).
4. Downgrade: recreate the columns and write each month's sum back as `interest_fact` (formula lost).

### Plan import

Column H (interest fact), per month (tech lead's call, after the builder check):

- **H is empty:** nothing changes (today's rule: a re-import never clears what was typed in).
- **H has a value and the month has entries in any category other than Imported:** the month is
  skipped and listed in the importer's summary ("kept: entered in the app"). Otherwise a re-import
  would add the spreadsheet's total on top of the payouts entered in the app and count them twice.
- **Otherwise:** the month's Imported entries are replaced by one Imported entry as in the migration
  (amount may be 0).

The importer's summary counts the replaced months as "interest facts" as today.

### UI

**Plan table.** The Interest received cell is no longer an input: it shows the month's sum (or a dash)
and, like the month name, opens the month's entries. Its accessible name says so ("November interest
received, open entries"). The plan table's Undo covers only the cells it still edits.

**Month dialog** (opened from the month name or the interest cell):

```
November 2026: interest received                             ₽4,321.00
Date     Category       Amount      Rate     In RUB
Nov 03   Coupons        ₽200.00              ₽200.00        ✎ 🗑
Nov 05   CNY deposit    ¥50.00      11.5     ₽575.00        ✎ 🗑
[+ Add entry]
```

- Add / edit row: date (default: today if it is in that month, else the month's last day), category
  dropdown (with "+ New category…" at the end: name and default currency), amount, currency
  (follows the category's default until changed by hand), rate (only for a foreign currency,
  prefilled as above, editable), the RUB value shown live.
- Delete asks for confirmation inline. The table and the plan row update after each save.
- Imported entries show their note (the old formula) on hover.

**Year summary card** under the plan table, titled "Interest received by category":

```
              Jan      Feb   …   Nov      Dec    Year
Coupons       ₽200     —         ₽300     —      ₽1,800
CNY deposit   —        —         ₽575     —      ₽2,100
Imported      ₽900     …                         ₽8,000
Total         ₽1,100   …                         ₽11,900
```

Amounts in whole rubles, a dash for no entries, categories sorted by year total (largest first).

## Left to the builder

- Exact component split, dialog vs side panel (follow the existing dialogs).
- Query invalidation between entries, the plan-vs-actual table and the summary.
- Index choices (at least `interest_entries(date)`).
- Error copy, following the existing UI wording.
