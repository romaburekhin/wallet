# Interest Entries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the tech lead (main session) runs Task 0 and Task 6 itself and briefs `backend-dev` / `frontend-dev` agents for the others, each in its own worktree branched from `interest-entries`; `code-reviewer` reviews every branch; merge only on green `make test lint`.

**Goal:** A month's "Interest received" on the Plan page becomes a list of payouts by category (date, category, amount, currency, bank rate), with a month dialog and a year summary by category.

**Architecture:** Two new tables (`income_categories`, `interest_entries`); a month's interest fact is computed from entries in `app/services/plans.py`, never stored; `plan_months.interest_fact/interest_formula` are migrated into "Imported" entries and dropped. New routes under `/api/income-categories`, `/api/interest-entries`, `/api/plans/{year}/interest-summary`. Frontend: the interest cell opens a month dialog; a summary card sits under the plan table.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, Postgres; React 19, TanStack Query, Tailwind v4, vitest.

**Spec:** `docs/superpowers/specs/2026-11-29-interest-entries-design.md`

## Global Constraints

- Money, amounts, rates: `Decimal` / `NUMERIC`, strings in JSON (`Money`, `FxRate` from `app/schemas/common.py`). A foreign entry without a rate is a 422, never 1.0.
- `value_base = amount × rate` quantized to `0.0001` with `ROUND_HALF_UP` (`amount` itself for the base currency); month and year sums add the rounded `value_base`s.
- A month with no entries has `interest_fact = null`; entries summing to 0 give `"0.0000"`.
- Income categories are a table (deliberate exception to "categories are enums", see spec). Fixed vocabularies stay enums: `SuggestedRateSource` goes in `app/schemas/enums.py`.
- Seeded categories, in this order: Coupons (RUB), Dividends (RUB), CNY deposit (CNY), RUB deposit (RUB), Imported (RUB). The importer and migration find "Imported" by name.
- Every number in tests, fixtures, mocks and docs is made up. No figures from Roma's data.
- Routers stay thin; logic in `app/services/`. The contract changes only in Task 0.
- Repo text in English; no explanatory captions under cards.
- Integration branch `interest-entries` (from `main`); nothing reaches `main` until Task 6.

## Review Focus

1. Backfilling an old month with a foreign entry while newer entries in that currency exist → the suggested rate is the one on or before the entry date, not the latest. Test in Task 2 (`test_suggested_rate_ignores_newer_entries`).
2. Plan re-import after payouts were entered in the app → the month is skipped and reported; its sum is unchanged. Test in Task 3 (`test_reimport_skips_months_with_app_entries`).
3. Deleting a month's last entry → `interest_fact` becomes null, the month drops out of `total_interest_fact` and the yield is null; a `plan_months` row with other inputs is untouched. Test in Task 2 (`test_last_entry_deleted_month_is_null`).
4. Changing the currency by hand, then the category → the currency stays as typed; picking a category before any hand change follows its default. Test in Task 4 (`keeps a hand-picked currency when the category changes`).
5. A duplicate category name differing only in case or surrounding spaces (" coupons ") → 409 with a readable message shown under the name field. Tests in Task 2 (`test_category_duplicate_name_case_insensitive`) and Task 4 (`shows a duplicate category name error`).

---

### Task 0: Contract (tech lead)

**Files:**
- Create: `backend/app/schemas/interest.py`, `backend/app/api/interest.py` (routes calling `not_implemented()` until Task 2), register in `app/main.py`.
- Modify: `backend/app/schemas/enums.py` (`SuggestedRateSource`), `backend/app/schemas/plan.py` (drop `PlanMonthUpdate.interest_fact`, `.interest_formula`, `PlanMonthRow.interest_formula`; `PlanMonthRow.interest_fact` docstring: sum of entries, null without entries), `backend/app/api/plans.py` (summary route stub).
- Modify: `backend/app/services/plans.py` minimal so it compiles against the new schemas (interest fact read as null until Task 2), `docs/api-contract.md`, `docs/data-model.md`; `make openapi`; frontend: delete the interest input from `PlanTable.tsx` (plain read-only cell for now), drop the fields from `api/mocks/plan.ts`, fix tests, so `make test lint` is green.

**Interfaces (Produces):**
- `SuggestedRateSource(StrEnum)`: `entry`, `fx_rate`.
- `IncomeCategoryCreate`: `name: str` (stripped, 1–60 chars), `default_ccy: CurrencyCode`.
- `IncomeCategoryRead`: `id: int`, `name: str`, `default_ccy: str`, `entry_count: int`.
- `InterestEntryWrite`: `date: dt.date`, `category_id: int`, `amount: Money`, `ccy: CurrencyCode`, `rate: FxRate | None = None`, `note: str | None` (max 500).
- `InterestEntryRead`: `id`, `date`, `category_id`, `category_name`, `amount: Money`, `ccy`, `rate: FxRate | None`, `value_base: Money`, `note`.
- `SuggestedRate`: `rate: FxRate`, `source: SuggestedRateSource`.
- `InterestSummaryRow`: `category_id`, `category_name`, `months: list[Money | None]` (12, index 0 = January), `total: Money`.
- `InterestSummary`: `year: int`, `rows: list[InterestSummaryRow]` (year total desc, then name), `month_totals: list[Money | None]` (12), `total: Money`.
- Routes:
  - `GET /api/income-categories` → `list[IncomeCategoryRead]` (name order); `POST` → 201 `IncomeCategoryRead`, 409 duplicate, 422 unknown currency.
  - `GET /api/interest-entries?year=Y[&month=M]` → `list[InterestEntryRead]` (date, then id).
  - `POST /api/interest-entries` → 201; `PUT /api/interest-entries/{id}` → 200; `DELETE` → 204; 404 unknown id; 422 per spec (foreign without rate, rate ≤ 0, rate on the base currency, unknown category or currency).
  - `GET /api/interest-entries/suggested-rate?ccy=XXX&date=YYYY-MM-DD` → `SuggestedRate`, 404 when nothing is found, 422 for the base currency.
  - `GET /api/plans/{year}/interest-summary` → `InterestSummary`; works without a plan (empty rows, zero total).

- [ ] **Step 1:** Write the schemas, enum, stubbed routes and docstrings carrying the spec's rules.
- [ ] **Step 2:** Update `services/plans.py`, the frontend cell, mocks and tests so everything compiles; `make openapi`.
- [ ] **Step 3:** `VIRTUAL_ENV= make test lint` → green; `git diff docs/openapi.json` shows only the new paths and the dropped fields.
- [ ] **Step 4:** Commit on `interest-entries`: "Contract: interest entries and income categories".

### Task 1: Models and migration (backend-dev)

**Files:**
- Create: `backend/app/models/interest.py` (`IncomeCategory`, `InterestEntry`), export in `app/models/__init__.py`.
- Modify: `backend/app/models/plan.py` (drop `interest_fact`, `interest_formula`).
- Create: `backend/alembic/versions/<rev>_interest_entries.py` (down_revision = current head, check `alembic heads`).
- Test: `backend/tests/test_interest_migration.py`.

**Interfaces (Produces):** `IncomeCategory(id, name, default_ccy, created_at)` with a unique index on `lower(name)`; `InterestEntry(id, date, category_id → restrict, amount NUMERIC(20,4), ccy → currencies, rate NUMERIC(20,8) null, note, created_at)`, index on `date`; check constraint `rate IS NULL OR rate > 0`.

- [ ] **Step 1: Failing tests** (pattern of `test_prices_migration.py`: downgrade to the previous head, seed with SQL, upgrade):
  - `test_upgrade_moves_facts_to_imported_entries`: plan 2025 month 3 `interest_fact=120.5000`, formula `=100+20.5`; month 7 `interest_fact=0`; month 9 contribution only → after upgrade two Imported entries: `2025-03-31` amount `120.5000` RUB rate null note `=100+20.5`; `2025-07-31` amount `0.0000`; month 9 row kept; month 3 and 7 rows gone if they had no other input.
  - `test_upgrade_seeds_categories`: the five names with their currencies.
  - `test_downgrade_restores_month_sums`: two entries in 2025-03 (`50`, and `10 CNY × 11.5`) → downgrade → `interest_fact = 165.0000`, formula null.
- [ ] **Step 2:** Run `VIRTUAL_ENV= uv run pytest tests/test_interest_migration.py -v` → FAIL.
- [ ] **Step 3:** Models and migration per the spec's Migration section (downgrade creates `plan_months` rows for months that need one).
- [ ] **Step 4:** Tests pass; full `make test` green.
- [ ] **Step 5:** Commit "Interest entries: models and migration".

### Task 2: Services and routes (backend-dev, same branch after Task 1)

**Files:**
- Create: `backend/app/services/interest.py`.
- Modify: `backend/app/services/plans.py` (month fact from entries), `backend/app/api/interest.py`, `backend/app/api/plans.py` (summary).
- Test: `backend/tests/test_interest_service.py`, `backend/tests/test_interest_api.py`.

**Interfaces (Produces):**
- `list_categories(session) -> list[IncomeCategoryRead]`; `create_category(session, body: IncomeCategoryCreate) -> IncomeCategoryRead` (raises `Conflict` on duplicate).
- `list_entries(session, year: int, month: int | None) -> list[InterestEntryRead]`; `create_entry(session, body) -> InterestEntryRead`; `update_entry(session, entry_id, body) -> InterestEntryRead`; `delete_entry(session, entry_id) -> None`.
- `suggested_rate(session, ccy: str, date: dt.date) -> SuggestedRate | None` (order: entry on/before date; `fx_rates` on/before date; earliest entry after date).
- `month_interest(session, year: int) -> dict[int, Decimal]` (month → sum; months without entries absent), used by `build_plan_vs_actual`.
- `interest_summary(session, year: int) -> InterestSummary`.

- [ ] **Step 1: Failing tests:**
  - `test_value_base_rounds_half_up`: `amount=10.0001`, `rate=11.55555555` → `value_base == Decimal("115.5568")`.
  - `test_entry_validation`: CNY without rate → 422; RUB with rate → 422; rate `0` → 422; unknown category → 422.
  - `test_month_fact_is_sum_of_entries`: entries `100` RUB and `10 CNY × 11.5` in 2025-04 → plan-vs-actual April `interest_fact == "215.0000"`, `interest_diff` and yield computed from it.
  - `test_entries_summing_to_zero_give_zero` (`+50`, `-50` → `"0.0000"`).
  - `test_last_entry_deleted_month_is_null` (Review Focus 3).
  - `test_suggested_rate_ignores_newer_entries`: CNY entries 2025-03-10 rate `11.0`, 2025-10-10 rate `12.0`; date 2025-05-01 → `11.0`, source `entry` (Review Focus 1).
  - `test_suggested_rate_falls_back_to_fx_rates_then_later_entry`: no entry before; `fx_rates` CNY 2025-01-01 `11.2` → `11.2` `fx_rate`; without that row → the later entry's rate; nothing → 404.
  - `test_category_duplicate_name_case_insensitive`: create "Coupons" again as `" coupons "` → 409 (Review Focus 5).
  - `test_summary_by_category`: three categories over two months → rows sorted by year total desc, `months[i]` null where empty, `month_totals` and `total` exact; works for a year without a plan.
  - `test_entries_list_by_year_and_month` ordering by date then id.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; routes thin (map `Conflict` → 409, `NotFound` → 404, `ValidationFailed` → 422 as the existing routers do).
- [ ] **Step 4:** Tests pass; `make test lint` green; `test_contract.py` passes against `docs/openapi.json`.
- [ ] **Step 5:** Commit "Interest entries: services and routes".

### Task 3: Plan importer (backend-dev, same branch after Task 2)

**Files:** Modify `backend/app/importers/plans.py`, `scripts/import_plans.py` (summary text); Test `backend/tests/test_plans_importer.py`.

**Interfaces (Produces):** `YearSummary.interest_kept: list[int]` (months skipped because they have app entries); `render_summary` prints "kept (entered in the app): <months>".

- [ ] **Step 1: Failing tests:**
  - `test_import_writes_imported_entry`: H=`300` for March → one Imported entry dated the month's last day, amount `300.0000`, note = the H formula when it is a formula.
  - `test_reimport_replaces_imported_entry`: H changes `300 → 310` → still one Imported entry, `310.0000`.
  - `test_reimport_skips_months_with_app_entries`: a Coupons entry in March, H=`300` → no Imported entry added, month in `interest_kept`, sum unchanged (Review Focus 2).
  - `test_empty_h_keeps_entries`: H empty → existing Imported entry kept.
  - `test_zero_h_imports_zero`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Pass; `test_golden_plans.py` still passes or skips. **Step 5:** Commit "Plan import writes Imported interest entries".

### Task 4: Month dialog (frontend-dev, parallel with Tasks 1–3, against mocks)

**Files:**
- Modify: `frontend/src/api/hooks.ts` (`useIncomeCategories`, `useCreateIncomeCategory`, `useInterestEntries(year, month)`, `useCreateInterestEntry`, `useUpdateInterestEntry`, `useDeleteInterestEntry`, `useSuggestedRate(ccy, date)`, `useInterestSummary(year)`; mutations invalidate entries, categories, `qk.plans`, the summary), `frontend/src/api/mocks/` (new `interest.ts`, wired into `mockApi`; mock plan-vs-actual sums mock entries).
- Create: `frontend/src/components/plan/InterestMonthDialog.tsx`, `frontend/src/components/plan/InterestEntryForm.tsx`.
- Modify: `frontend/src/components/plan/PlanTable.tsx` (month name and interest cell open the dialog).
- Test: `frontend/src/components/plan/InterestMonthDialog.test.tsx`.

**Interfaces (Consumes):** Task 0 types from `src/api/schema.d.ts`.

- [ ] **Step 1: Failing tests:**
  - `opens from the month name and from the interest cell` (accessible name "November interest received, open entries").
  - `lists the month's entries with amount, rate and RUB value, and the month total`.
  - `adds an entry: category default currency, prefilled suggested rate, live RUB value` (mock suggests `11.5`; amount `10` → shows `₽115.00`).
  - `keeps a hand-picked currency when the category changes` (Review Focus 4).
  - `adds a category from the dropdown and selects it`; `shows a duplicate category name error` (Review Focus 5).
  - `blocks saving a foreign entry without a rate`.
  - `edits and deletes an entry after an inline confirmation; the plan row total updates`.
  - `defaults the date to today inside the current month, else the month's last day`.
  - `shows an imported entry's note on hover`.
- [ ] **Step 2:** Run `npx vitest run src/components/plan` → FAIL. **Step 3:** Implement, following the existing dialog and field components; the form also has an optional Note field. **Step 4:** Pass; `npx tsc -b`, `npm run lint`. **Step 5:** Commit "Plan: interest received month dialog".

### Task 5: Year summary card (frontend-dev, same branch after Task 4)

**Files:** Create `frontend/src/components/plan/InterestSummaryCard.tsx`; Modify `frontend/src/pages/PlanPage.tsx` (card under the plan table); Test `frontend/src/components/plan/InterestSummaryCard.test.tsx`.

- [ ] **Step 1: Failing tests:** `shows categories by year total with a column per month and a Year column`; `shows a dash for an empty month and whole rubles`; `has a Total row equal to the month totals`; `is hidden when the year has no entries`; `sits under the plan table`.
- [ ] **Step 2–4:** FAIL → implement → pass, typecheck, lint. **Step 5:** Commit "Plan: interest received by category".

### Task 6: Integration (tech lead)

- [ ] Review each branch with `code-reviewer`; verify fixes; merge into `interest-entries`.
- [ ] Grep the branch diff for real figures (the list in memory) → none.
- [ ] On a DB copy (`wallet_smoke`): run the migration, compare every month's `interest_fact` before and after (must be equal), screenshot the Plan page, the dialog and the summary.
- [ ] `make backup`; stop backend; squash-merge `interest-entries` into `main`; `make test lint`; push; start backend (runs the migration); check the live plan-vs-actual totals equal the pre-migration ones.
- [ ] Update `docs/PLAN.md`; demo for Roma.
