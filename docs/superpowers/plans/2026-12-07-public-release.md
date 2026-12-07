# Public Release with Demo Data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a cloned Wallet starts with removable demo data, Roma's live database is untouchable by it, and the repository is published publicly with a clean history, a README, screenshots and a `v1.0.0` release.

**Architecture:** A single-row `app_state` table holds the database's data mode (`fresh` | `demo` | `own`). A deterministic generator in `services/demo.py` seeds a fresh, empty database on backend start; `DELETE /api/demo` wipes everything only in mode `demo`. The frontend shows a banner with a removal dialog in demo mode. The rest (cleanup, hook, README, publication) is tech-lead work outside the agents' folders.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, Postgres 17, pytest; React 19, TanStack Query, vitest; Docker Compose, Make, git, gh.

**Spec:** `docs/superpowers/specs/2026-12-07-public-release-design.md`

## Global Constraints

- Money, quantities, prices, FX: `Decimal` / `NUMERIC`, strings in JSON. A missing FX rate is an error, never 1.0.
- Categories are enums in `backend/app/schemas/enums.py` (income categories stay the existing table exception).
- Business logic in `backend/app/services/` with unit tests; routers stay thin.
- The contract (schemas, route signatures, `docs/openapi.json`) changes only via the tech lead.
- Everything in the repo is in English.
- Demo data is invented: no value, name, bank, counterparty or proportion derived from Roma's data. Demo currencies: RUB, USD, EUR, CNY, GBP only. Demo instruments: made-up names and tickers, `price_source = manual`.
- Nothing may seed into, or wipe, a database whose mode is not `fresh` (seed) or `demo` (wipe).
- Agents never click or edit in the live app (:8010 / :5173); clicking is allowed only on smoke copies.
- Commit identity for the public repo: `romaburekhin <romaburekhin@gmail.com>`.
- Briefs, tests, mocks and docs use made-up numbers only.

## Review Focus

1. **Roma's live database on migration** must become `own` (it has snapshots and positions); seeding must then do nothing and `DELETE /api/demo` must return 409. Pinned in Task 1 (`test_migration_sets_own_when_data_exists`) and Task 2 (`test_seed_if_fresh_skips_own`).
2. **A visitor removes the demo and restarts:** the empty database is mode `own` and must not be seeded again. Pinned in Task 2 (`test_no_reseed_after_removal`).
3. **Seeding near a boundary:** today a Saturday, a Sunday, or Jan 1–3 (the last Saturday falls in the previous year, the plan year has no past months). Pinned in Task 2 (`test_seed_dates_on_boundaries`, parametrized).
4. **Removal with things the visitor added:** a custom income category, entries in it, a draft week, an archived position. All gone; categories back to the seeded five. Pinned in Task 1 (`test_remove_demo_wipes_user_additions`).
5. **Removal fails (409 or network):** the dialog shows the message and stays open, the banner stays; on success no stale page shows demo numbers. Pinned in Task 4 (`keeps the dialog open with the error`, `shows empty pages after removal`).

---

### Task 0: Contract (tech lead)

**Files:**
- Modify: `backend/app/schemas/enums.py` (add `DataMode`)
- Create: `backend/app/schemas/app_state.py`
- Create: `backend/app/api/app_state.py` (stub routes raising `NotImplementedError`)
- Modify: `backend/app/main.py` (register the router)
- Modify: `docs/api-contract.md` (Phase 7 section), `docs/openapi.json`, `frontend/src/api/schema.d.ts` via `make openapi`

**Interfaces:**
- Produces:
  - `class DataMode(StrEnum): FRESH = "fresh"; DEMO = "demo"; OWN = "own"`
  - `class AppStateRead(BaseModel): data_mode: DataMode; demo_seeded_at: dt.datetime | None`
  - `GET /api/app-state` → `AppStateRead`, operationId `get_app_state`
  - `DELETE /api/demo` → 204, operationId `remove_demo`; 409 `{"detail": "There is no demo data to remove."}` when the mode is not `demo`

- [ ] **Step 1:** Add the enum, the schema and the stub router (prefix none; paths `/app-state` and `/demo`, tag `app-state`); register it in `main.py`.
- [ ] **Step 2:** Run `make openapi`; check `docs/openapi.json` has both paths and `frontend/src/api/schema.d.ts` has `AppStateRead` and `DataMode`.
- [ ] **Step 3:** Document both routes and the three modes in `docs/api-contract.md`.
- [ ] **Step 4:** Commit on branch `public-release` ("Phase 7 contract: app state and demo removal").

---

### Task 1: App state and demo removal (backend-dev)

**Files:**
- Create: `backend/app/models/app_state.py`, register in `backend/app/models/__init__.py`
- Create: `backend/alembic/versions/<rev>_app_state.py` (down_revision `a9d3f5b7c2e1`)
- Create: `backend/app/services/app_state.py`
- Modify: `backend/app/api/app_state.py` (replace the stubs)
- Modify: `backend/tests/conftest.py` (reset `app_state` to `own` after each test; see Step 1)
- Test: `backend/tests/test_app_state.py`, `backend/tests/test_app_state_migration.py`

**Interfaces:**
- Consumes: `DataMode`, `AppStateRead` (Task 0)
- Produces:
  - Model `AppState`: table `app_state`, columns `id` (smallint PK, check `id = 1`), `data_mode` (text, check in the three values), `demo_seeded_at` (timestamptz, nullable)
  - `get_state(session: Session) -> AppStateRead`
  - `lock_state(session: Session) -> AppState` (`SELECT … FOR UPDATE` on the row)
  - `remove_demo(session: Session) -> None` (raises `Conflict("There is no demo data to remove.")` unless mode is `demo`)
  - `SEEDED_CATEGORIES: tuple[tuple[str, str], ...]` moved here from the migration's copy (same five rows)

- [ ] **Step 1: Write the failing tests**

`test_app_state_migration.py` (downgrade to `a9d3f5b7c2e1`, insert data, upgrade):
- `test_migration_sets_own_when_data_exists`: with one snapshot → `data_mode == "own"`; with one position and no snapshot → `"own"`.
- `test_migration_sets_fresh_when_empty`: empty tables → `"fresh"`, `demo_seeded_at is None`.
- `test_single_row`: inserting a second row fails (check constraint).

`test_app_state.py` (API through the test client):
- `test_get_app_state`: returns `{"data_mode": ..., "demo_seeded_at": ...}`.
- `test_remove_demo_refused_unless_demo`: for `own` and `fresh` → 409 with the detail above; tables untouched.
- `test_remove_demo_wipes_user_additions`: set mode `demo`, create a position, an archived position, an instrument with a price, FX rates, a final week, a draft, a plan with months, a custom category "Rent" with an entry, an entry in "Coupons" → `DELETE /api/demo` 204; every data table empty; `income_categories` names == the seeded five; `currencies` unchanged; mode `own`.

The conftest's `_clean_tables` also sets `app_state` back to mode `own`, `demo_seeded_at` null, after every test.

- [ ] **Step 2:** Run `cd backend && uv run pytest tests/test_app_state.py tests/test_app_state_migration.py -q`. Expected: FAIL (no table).
- [ ] **Step 3:** Implement the model, the migration (inserts the single row with `own` when `snapshots` or `positions` has any row, else `fresh`), the service and the routes. `remove_demo` runs in one transaction under `lock_state`, deletes in FK-safe order (same table list as `DATA_TABLES` in conftest plus `income_categories`), re-inserts the seeded categories, sets mode `own`.
- [ ] **Step 4:** Run the same tests, then the whole suite. Expected: PASS.
- [ ] **Step 5:** Commit ("App state: data mode and demo removal").

---

### Task 2: Demo generator and seeding (backend-dev)

**Files:**
- Create: `backend/app/services/demo.py`
- Create: `backend/app/demo.py` (CLI entry: `python -m app.demo seed-if-fresh`)
- Test: `backend/tests/test_demo.py`

**Interfaces:**
- Consumes: `lock_state`, `get_state` (Task 1); the existing snapshot, FX, plan and interest models/services.
- Produces:
  - `last_saturday(today: dt.date) -> dt.date` (on or before `today`)
  - `seed_demo(session: Session, today: dt.date) -> None` (writes everything, sets mode `demo`, `demo_seeded_at = now()`; caller commits)
  - `seed_if_fresh(session: Session, today: dt.date) -> bool` (True when it seeded)
  - CLI: exits 0 always; prints `Demo data seeded.` or `Demo data not seeded: database is <mode>.`; does nothing when env `WALLET_DEMO_AUTOSEED=0`

- [ ] **Step 1: Write the failing tests** (`today = dt.date(2026, 12, 9)` unless stated)
- `test_seed_if_fresh_seeds_empty_fresh`: mode `fresh`, empty → True; mode `demo`.
- `test_seed_if_fresh_skips_own`: mode `own` with an empty database → False; nothing written.
- `test_seed_if_fresh_skips_nonempty_fresh`: mode `fresh` but one position exists → False.
- `test_no_reseed_after_removal`: seed, `remove_demo`, `seed_if_fresh` → False, tables empty.
- `test_deterministic`: two seeds on two clean databases (same `today`) give identical `GET /api/snapshots` and `GET /api/history/by-asset-class` JSON.
- `test_seed_shape`:
  - the latest snapshot is a draft dated `last_saturday(today)`; the finals before it are weekly, the oldest about two years back;
  - the newest 8–10 finals have position rows, older finals only class-level rows (`position_id is None`);
  - every final has FX rates for every non-base currency its rows use;
  - currencies used ⊆ {RUB, USD, EUR, CNY, GBP};
  - 12–18 positions, each class used at least once, at least one archived; every instrument has `price_source == "manual"`;
  - investment-portfolio flags on deposits, bonds, shares and funds only;
  - a plan for `today.year` and plan-vs-actual returns 200;
  - interest entries in at least three categories over at least four months;
  - the latest final's net worth is between 3,000,000 and 9,000,000 RUB.
- `test_endpoints_clean_on_demo`: after seeding, these return 200: `/api/snapshots`, the draft's detail, `/api/history/by-asset-class`, `/api/history/invest-portfolio`, `/api/history/invest-by-asset`, `/api/plans/{year}/plan-vs-actual`, `/api/plans/{year}/interest-summary`; no final week has issues other than `large_change`.
- `test_seed_dates_on_boundaries` (parametrized `today`: 2026-12-12 Sat, 2026-12-13 Sun, 2027-01-01, 2027-01-03): the draft date is `last_saturday(today)`, the plan year is `today.year`, plan-vs-actual for that year returns 200.
- `test_refresh_prices_fetches_nothing`: refreshing the draft's prices with the fake providers makes no provider call.
- `test_cli_respects_autoseed_off`: with `WALLET_DEMO_AUTOSEED=0` the CLI seeds nothing.

- [ ] **Step 2:** Run `uv run pytest tests/test_demo.py -q`. Expected: FAIL.
- [ ] **Step 3:** Implement. `random.Random(20261207)` for every random choice; amounts rounded to whole units (prices to 2 dp); the persona and names from `frontend/src/api/mocks/data.ts` minus the RSD/CAD accounts (replace with a GBP account at "City Bank"). Use the existing services for anything they validate (creating weeks, rows, finalizing) so the demo obeys the same rules as real data; class-level legacy weeks may be inserted directly like the Excel importer does.
- [ ] **Step 4:** Run the tests and the whole suite. Expected: PASS; seeding takes under 10 s.
- [ ] **Step 5:** Commit ("Demo data: deterministic generator and seed-if-fresh").

---

### Task 3: Wiring: compose, `make demo`, golden gating (backend-dev)

**Files:**
- Modify: `docker-compose.yml`, `Makefile`, `scripts/README.md` (if it mentions `make test`), `backend/tests/test_golden_import.py`, `backend/tests/test_golden_plans.py` only if needed
- Test: manual verification steps below

**Interfaces:**
- Produces: `make demo`, `make demo-clean` (`make hooks` belongs to Task 6)

- [ ] **Step 1:** Backend command becomes `alembic upgrade head && python -m app.demo seed-if-fresh && fastapi dev …`.
- [ ] **Step 2:** Compose profile `demo` with `demo-backend` (DB `wallet_demo`, host port 8011, same command) and `demo-frontend` (host port 5174, proxy to `demo-backend`).
- [ ] **Step 3:** `make demo`: `CREATE DATABASE wallet_demo` if it does not exist (via `docker compose exec -T db psql`), then `docker compose --profile demo up --build -d demo-backend demo-frontend`, then print the URL. `make demo-clean`: stop and remove the two services, then `DROP DATABASE IF EXISTS wallet_demo WITH (FORCE)`. The name `wallet_demo` is a Make constant used in both; no variable override.
- [ ] **Step 4:** `make test`: set `WALLET_REQUIRE_GOLDEN=1` only when `data/Wallet.xlsx` exists (`$(if $(wildcard ../data/Wallet.xlsx),…)` or a shell test).
- [ ] **Step 5: Verify** (in the worktree, against the test Postgres only): `make test lint` green; `docker compose config --profiles demo` lists both services. The live `make demo` run is the tech lead's (Task 5).
- [ ] **Step 6:** Commit ("make demo / demo-clean; golden tests required only with the real Excel").

---

### Task 4: Demo banner and removal (frontend-dev)

**Files:**
- Modify: `frontend/src/api/hooks.ts` (`qk.appState`, `useAppState`, `useRemoveDemo`)
- Modify: `frontend/src/api/mocks/index.ts` (mode in mock state, default `own`; `setMockDataMode(mode)` for tests; `appState()`, `removeDemo()` that empties positions, instruments, snapshots, FX, plans and interest entries and resets categories)
- Create: `frontend/src/components/layout/DemoBanner.tsx`
- Modify: `frontend/src/components/layout/AppShell.tsx` (banner at the top of `<main>`, above the `ErrorBoundary`)
- Modify: `frontend/src/pages/DashboardPage.tsx` (empty-state copy)
- Test: `frontend/src/components/layout/DemoBanner.test.tsx`

**Interfaces:**
- Consumes: `GET /api/app-state`, `DELETE /api/demo` (Task 0 types)
- Produces: `useAppState()`, `useRemoveDemo()`; on success `useRemoveDemo` calls `queryClient.resetQueries()` (every query) and navigates to `/`.

Exact copy:
- Banner: "You're looking at demo data." + button "Remove demo data"
- Dialog title: "Remove demo data?"
- Dialog description: "Everything in Wallet is deleted: the demo portfolio, its history, plans and interest, and anything you added. You start with an empty tracker. This cannot be undone."
- Confirm label: "Remove demo data" (destructive)
- Dashboard empty state: "No finalized weeks yet. Start a weekly check-in and your net worth will show up here."

- [ ] **Step 1: Write the failing tests** (render the app routes with mocks):
- `shows the banner only in demo mode`: mode `own` → no banner; `demo` → banner with the button.
- `removes the demo after confirmation`: click button → dialog with the exact title/description; Cancel closes and nothing is removed; confirm → banner gone, URL `/`.
- `shows empty pages after removal`: after removal, Dashboard shows the empty-state copy above, History "No snapshots yet.", Plan its "No plans yet…" notice, Check-in the start-week screen; no demo number from before removal is in the document.
- `keeps the dialog open with the error`: the mock answers 409 → the dialog stays open showing "There is no demo data to remove.", the banner stays.
- `has no banner while app state loads or fails`: a failing `/app-state` shows no banner and the page still renders.

- [ ] **Step 2:** Run `npx vitest run src/components/layout/DemoBanner.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement with the existing `ConfirmDialog` (`pending`, `error`, `destructive`). The banner is a slim full-width strip in the existing tokens, not a card; no caption text beyond the copy above.
- [ ] **Step 4:** Run the file, then `npm run -s typecheck && npm run -s test && npm run -s lint`. Expected: PASS.
- [ ] **Step 5:** Commit ("Demo banner: remove demo data from the interface").

---

### Task 5: Review, merge, live migration, fresh-clone smoke (tech lead)

- [ ] **Step 1:** `code-reviewer` on each branch; fix loop; verify fixes.
- [ ] **Step 2:** Merge procedure: `make backup` → `docker stop wallet-backend-1` → squash merges → `VIRTUAL_ENV= make test lint` → rm `backend/app` `__pycache__` → `docker start wallet-backend-1`.
- [ ] **Step 3: Verify live (read-only):** `GET :8010/api/app-state` → `own`; the backend log shows "Demo data not seeded: database is own."; net worth of the latest final and the snapshot count equal what they were before the merge.
- [ ] **Step 4: Fresh-clone smoke** (headless browser on smoke ports only): `make demo` → :5174 shows demo data and the banner; screenshot; remove via the dialog → empty pages; `make demo-clean`; `make demo` again → seeded again (new database). Then restart only `demo-backend` after a removal → not reseeded.
- [ ] **Step 5:** Push.

---

### Task 6: Identity, real-values list, pre-commit guard (tech lead)

**Files:**
- Create: `.githooks/pre-commit`, `Makefile` target `hooks`
- Create (git-ignored): `data/real-values.txt`

- [ ] **Step 1:** `git config user.email romaburekhin@gmail.com` and `git config user.name romaburekhin` (repo-local; worktrees share it).
- [ ] **Step 2:** Generate `data/real-values.txt` read-only from the live DB: position names, institutions, counterparties, non-empty comments, income category names added by Roma, and every distinct amount ≥ 1,000 from `snapshot_items.value_ccy`, `plans`, `plan_months`, `interest_entries` in three forms (`1234567`, `1,234,567`, `1 234 567`, integer part only). Show Roma the non-numeric part for review.
- [ ] **Step 3:** Hook: fail when the author or committer email is not `romaburekhin@gmail.com`; fail when an added line in the staged diff contains a list entry (fixed-string, case-insensitive, entries shorter than 4 characters skipped), printing file and line but not the matched value; without the list file, skip only that check.
- [ ] **Step 4:** `make hooks` sets `core.hooksPath .githooks`. Verify: a staged line with a list value is rejected; a commit with `-c user.email=other@example.com` is rejected; a clean commit passes.
- [ ] **Step 5:** Commit.

---

### Task 7: Docs cleanup and full scan (tech lead)

- [ ] **Step 1:** Make generic: `docs/PLAN.md`, `docs/data-model.md`, `.claude/agents/qa-tester.md`, `docs/superpowers/specs/*`, `docs/superpowers/plans/*`, importer comments in `backend/app/importers/` and `scripts/` that describe Roma's own rows or values. Keep the story and the spreadsheet layout.
- [ ] **Step 2:** Scan every tracked file: `git ls-files -z | xargs -0 grep -nFi -f <(awk 'length>=4' data/real-values.txt)`; plus a grep for the work email domain. Fix each hit or note it as a false positive in the scan log (scratchpad, not the repo).
- [ ] **Step 3:** `make test lint`; commit.

---

### Task 8: README, license, screenshots (tech lead)

- [ ] **Step 1:** Screenshots from `make demo` at 1280 px: dashboard, a check-in block, review, plan vs actual (and the dashboard in dark mode). Save to `docs/screenshots/*.png`; check each for anything real.
- [ ] **Step 2:** `LICENSE`: MIT, copyright `2026 romaburekhin`.
- [ ] **Step 3:** README sections: what Wallet is and why; screenshots; features; quick start (`make up`, open http://localhost:5173, demo data and how to remove it, `make demo` for a side copy); stack; how it was built (tech lead and agents, contract first, worktrees and hooks, reviews, links to `docs/PLAN-overview.md` and the specs); license.
- [ ] **Step 4:** Commit.

---

### Task 9: Clean history and publication (tech lead, Roma's OK at step 4)

- [ ] **Step 1:** `make backup`; `git bundle create backups/wallet-history-2026-12.bundle --all`; `git bundle verify` passes.
- [ ] **Step 2:** Final scan (Task 7 step 2) on `main`.
- [ ] **Step 3:** `git checkout --orphan public && git commit -m "Wallet v1.0"` (identity from Task 6); `git diff main public` is empty; `git log` has one commit by `romaburekhin <romaburekhin@gmail.com>`.
- [ ] **Step 4:** Ask Roma, quoting what will happen: delete the private `romaburekhin/wallet` on GitHub and recreate it public. Only on a clear yes: `gh repo delete romaburekhin/wallet --yes` (Roma runs `gh auth refresh -s delete_repo` if the scope is missing), `gh repo create romaburekhin/wallet --public --description "…"`.
- [ ] **Step 5:** Locally: `git branch -D main && git branch -m public main`; push `main` with upstream; `git tag v1.0.0`, push the tag; `gh release create v1.0.0` with short notes.
- [ ] **Step 6: Verify:** CI green on the public repo; a fresh clone in the scratchpad passes `make test lint`; `:8010/api/app-state` still `own` and the live app unchanged.
- [ ] **Step 7:** Update `docs/PLAN.md` / `docs/PLAN-overview.md` (phase 7 done) and memory; demo and retro for Roma.
