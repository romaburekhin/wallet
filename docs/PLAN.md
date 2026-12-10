# Wallet: project plan

A personal portfolio tracker that replaces the "Wallet" Google Sheet. Also a learning project for working with a team of Claude Code subagents.

Status: **approved 2026-11-14.** Phase 0 (foundation) is done.

---

## 1. What we're building and why

Today's process: once a week Roma updates balances, quantities and prices in the spreadsheet (`st_assets`, `shares`, `bonds`, `funds`, `crypto`), edits the rates of 8 currencies by hand, the `model` sheet converts everything to rubles, and the per-asset-type totals are pasted as values into the history (90 dates, 2024-09-22 → 2026-11-14). A separate `Invest portfolio` sheet compares the plan (15% a year plus monthly contributions) with the actual result.

What went wrong in the previous attempt (MyWallet on Streamlit):
- UX: the interface looks like an admin panel, there is no proper dashboard;
- broken history: snapshots are spread across different tables and incomplete, `shares`/`Shares` were written as different strings, history is hard-coded, saving overwrites whole tables, and a missing FX rate is silently treated as 1.0.

**Goal:** update the portfolio on the laptop in 10–15 minutes a week and see:
1. current net worth (assets − liabilities) and its change over the week, month and year to date;
2. breakdown by asset type and by currency;
3. full, continuous history, including what was imported from the spreadsheet;
4. plan vs actual for the investment portfolio (actual vs the planned path with planned contributions).

**Not doing (for now):** phone access, income/expense budgeting, splitting travel expenses, tracking every transaction, multiple users.

---

## 2. Decisions

| Question | Decision |
|---|---|
| Scope | Portfolio + weekly snapshots, plan vs actual for investments |
| Input model | Update balances and quantities only. Cash flows (contributions, withdrawals, income) were built in phase 2 and **removed** on Roma's request on 2026-11-15 |
| Users and devices | Roma only. **MVP on the laptop only**, phone later as a separate phase |
| Where it runs | MVP locally (`docker compose up`). Cloud, login and PWA come in the "Mobile access" phase |
| Prices | Automatic: CBR FX rates, MOEX ISS, CoinGecko. Manual input as a fallback. Separate phase after the core |
| Stack | FastAPI (Python) + React/TypeScript |
| Agents | Subagents with roles. The main session is the tech lead and does the final code review. Roma reviews the product: demos and reconciling numbers |
| Investment portfolio | Deposits + bonds (all currencies) + Russian shares, **without the sheet's manual adjustment** |
| Negative receivables | A separate `liability` class |

---

## 3. Architecture

```
┌──────────────────────────┐        ┌──────────────────────────┐       ┌─────────────┐
│ Frontend (React SPA)     │──/api─▶│ Backend (FastAPI)        │──────▶│ Postgres    │
│ Vite, TS, Tailwind,      │        │ SQLAlchemy 2 + Alembic   │       │ (Docker)    │
│ shadcn/ui, TanStack Query│        │ Pydantic v2, pytest      │       └─────────────┘
│ Recharts                 │        │ price providers:         │
└──────────────────────────┘        │  CBR · MOEX ISS · CoinGecko
                                    └──────────────────────────┘
```

**Backend:** Python 3.12, `uv`, FastAPI, SQLAlchemy 2.0, Alembic (migrations), Pydantic v2, pytest, ruff. Money is stored as `NUMERIC`/`Decimal`, never float. Business logic (conversion to the base currency, aggregates, plan vs actual) lives in a separate `services/` layer with unit tests, not in the routers.

**Frontend:** React 19 + TypeScript + Vite, Tailwind + shadcn/ui, TanStack Query, React Router, Recharts. API types are generated from the backend's OpenAPI schema (`openapi-typescript`). This is the **contract** between the backend and frontend agents. Desktop-first, with fluid layouts where possible so a phone layout later is not a rewrite.

**Running locally:** `docker compose up` starts Postgres, the backend and the frontend. Data lives in a Docker volume, plus `make backup` dumps the DB to a file.

**Later, in the "Mobile access" phase:** one Docker image (FastAPI serves the API and the built frontend) on Render + Neon Postgres (EU) or a VPS. Single-user auth (login and password, httpOnly cookie), PWA. The host is chosen then.

**Repository:** monorepo, git + private GitHub, CI on GitHub Actions (ruff, pytest, tsc, eslint, build).

```
wallet/
├── backend/          app/{api,models,schemas,services,providers}, alembic/, tests/
├── frontend/         src/{pages,components,api,lib}
├── scripts/          import_excel.py
├── docs/             PLAN.md, data-model.md, api-contract.md
├── .claude/agents/   subagent definitions
├── docker-compose.yml
└── CLAUDE.md
```

---

## 4. Data model

The key idea that fixes the history: **a snapshot is stored in full and is immutable**. It holds every position with its quantity, price and FX rate at that moment. All aggregates (by type, by currency, totals) are computed from the snapshot and never stored separately. Asset type is an enum, not a free-form string.

| Table | Purpose | Key fields |
|---|---|---|
| `currencies` | Currency list | code (RUB, USD, EUR, CNY, GBP, CHF, CAD, RSD), is_base |
| `instruments` | Securities and crypto | asset_class, ticker, isin, name, ccy, face_value, price_source (`moex`/`coingecko`/`manual`), external_id |
| `positions` | What Roma holds | name, asset_class, ccy, institution (a bank, a broker, an exchange…), instrument_id?, counterparty? (for receivables and debts), in_invest_portfolio, is_active, comment |
| `snapshots` | Weekly cut | date, status (`draft`/`final`), source (`app`/`legacy_import`), note |
| `snapshot_items` | A position in a snapshot | snapshot_id, position_id?, asset_class, qty, price, ccy, fx_rate, value_ccy, value_base |
| `fx_rates` | FX rates | date, ccy, rate_to_base, source |
| `plans`, `plan_months` | Plan vs actual | year, start_value, annual_rate, tax_factor; monthly contributions (overridable) |

`asset_class` (enum): `bank_cash`, `cash`, `deposit`, `receivable` (owed to Roma), `liability` (Roma owes), `share`, `bond`, `fund`, `crypto`.

**Liabilities.** AR rows in `st_assets` with a negative balance (e.g. a credit card balance, a personal debt) become `liability` on import. A position's class follows what the account is, not today's sign: an overdrawn bank card (e.g. a card at −50 CAD) stays `bank_cash`, otherwise it could never go back above zero. Net worth = assets − liabilities; the dashboard shows liabilities on a separate line.

**Investment portfolio for plan vs actual.** By default `in_invest_portfolio` is set on deposits, bonds and RUB shares, as in the sheet's formula, but without its manual adjustment. The flag can be toggled on any position.

**Importing the spreadsheet history:** the old snapshots (90 dates) exist only at the asset-type level (rows 63–70 of the `model` sheet, Total in row 71). They are imported as snapshots with `source=legacy_import`, whose `snapshot_items` are per type, without positions. Charts by type are continuous from 2024-09. Per-security history starts with the first snapshot made in the new app. Current positions come from the source sheets and become the first full snapshot. Monthly interest facts from `Invest portfolio` (as `cash_flows` of type income) and the 2026/2027 plan parameters are imported too.

The import produces a **data-quality report**, e.g. an account recorded with the wrong currency, or a row in `bonds` whose formulas are shifted to the neighbouring row.

**Reconciliation (golden test):** the total of the imported 2026-11-14 snapshot must match the spreadsheet per asset type and overall. This is the main correctness test. Expected differences (the removed manual adjustment, liabilities shown separately) are explained in the reconciliation report.

---

## 5. Screens (desktop)

1. **Dashboard:** net worth (RUB, USD/EUR switch), delta for week/month/YTD, stacked area by asset type over the whole history, breakdown by type and by currency, liabilities shown separately, a small plan-vs-actual widget.
2. **Weekly check-in** (the main flow), a step-by-step wizard:
   1. a draft snapshot is created as a copy of last week;
   2. FX rates and prices: entered by hand; after the "Auto prices" phase they are fetched automatically;
   3. balances and quantities are edited in one table with spreadsheet-like keyboard navigation. The change vs last week is shown next to each value, suspicious jumps are highlighted;
   4. review: total, delta, breakdown, then "Finalize". A final snapshot can be reopened; edits are logged.
3. **Positions:** list by type, add/archive, a card with value history.
4. **History:** all snapshots, open any of them, compare two.
5. **Plan vs actual:** the year's plan parameters, a monthly table and a "plan vs actual" chart against the planned path (planned contributions included).
6. **Settings:** currencies, price sources, ticker mapping, the "in investment portfolio" flag.

Design: a clean finance dashboard, dark and light themes, large numbers. Visual direction: **Cloud** (soft modern, chosen by Roma after phase 1).

UI language: English.

---

## 6. Agent team and who reviews what

The main session acts as **tech lead/orchestrator**: owns the plan, splits work into tasks, briefs agents, reviews code, merges, and talks to Roma. Agents are defined in `.claude/agents/*.md`, each with its own prompt, tool set and area of responsibility.

| Agent | Area | Tools | What it demonstrates |
|---|---|---|---|
| `backend-dev` | `backend/`, `scripts/` | everything, edits limited to its folders by a hook | Implementing against a contract, TDD |
| `frontend-dev` | `frontend/` | everything, edits limited to `frontend/` by a hook; frontend-design skill | Working in parallel with the backend through generated types and mocks |
| `qa-tester` | `backend/tests/`, `frontend/e2e/` | Bash, Read, Write (tests only) | Reconciliation with the spreadsheet, Playwright e2e |
| `code-reviewer` | the whole repo | **read-only** | An AI agent with "fresh eyes": it didn't write the code and can't change it, so it doesn't bend the code to its own taste |

**Who reviews what:**
- **code** is reviewed by the tech lead together with `code-reviewer`. Merge only after green tests and the tech lead's review. Roma doesn't need to read code;
- **product** is reviewed by Roma: after each phase there is a demo, Roma checks that screens are convenient and numbers match the spreadsheet, and gives feedback as a product owner.

**How agents work together:**
- **contract first:** before parallel work the tech lead fixes the OpenAPI schema and the data model, and both dev agents build against it;
- **parallelism through git worktrees:** backend-dev and frontend-dev work at the same time in isolated copies of the repo, no conflicts, the tech lead merges;
- **task cycle:** dev agent implements → qa-tester writes and runs tests → code-reviewer + tech lead review → fixes → merge;
- after each phase, a **demo for Roma** and a short retro on the agent work: who did what, where they went wrong, how many tokens it cost.

---

## 7. Phases

| # | Phase | Who | Result | Checkpoint with Roma |
|---|---|---|---|---|
| 0 | **Foundation** | tech lead | git + GitHub, monorepo skeleton, docker-compose, CLAUDE.md, agent definitions, `data-model.md`, draft OpenAPI | Plain-language data model review |
| 1 | **Core + import** | backend-dev ∥ frontend-dev, then qa | DB schema + migrations, positions CRUD, spreadsheet import + quality report + golden test ∥ frontend shell, design system, navigation on mocks | Roma sees his data, picks the visual direction |
| 2 | **Weekly check-in** | backend ∥ frontend, qa, reviewer | Draft/final snapshot, balance input, manual FX rates and prices; then 2.5: CBR rates, position/instrument editing, per-class history, check-in table polish | Roma does a week's check-in alongside the spreadsheet |
| 3 | **Dashboard and history** | backend ∥ frontend, reviewer | Aggregates, charts, currency switch and per-class history (built in 2.6); month and YTD deltas (done 2026-11-16). Snapshot comparison and per-position history charts deferred by Roma | |
| 4 | **Plan vs actual** | backend ∥ frontend, qa | 2026/2027 plans, monthly plan vs actual against planned contributions | Reconciled with the Invest portfolio sheet (golden test, all 24 months). **MVP done (local)**, done 2026-11-18 |
| 5 | **Auto prices** | 3 agents in parallel (MOEX, CoinGecko, Yahoo) | Providers behind a common interface, caching, manual override; then 5.1–5.6: check-in split by block, sortable grid, Change column, invest share of net worth. Done 2026-11-20/21 | A good fan-out demo |
| 6 | **Switch-over** | Roma | 2–3 weeks in parallel with the spreadsheet, reconciling totals, then the spreadsheet is frozen. Started 2026-11-23, first parallel check-in 2026-11-28. **Done 2026-12-07:** totals reconciled, the spreadsheet is frozen | |
| 6.1 | **Interest received as entries** | agents | Done 2026-11-29: a month's interest received is the sum of payouts by category (bank rate for foreign currencies), month dialog on the Plan page, year summary by category. Spec `docs/superpowers/specs/2026-11-29-interest-entries-design.md` | During the switch-over |
| 7 | **GitHub publication** | backend-dev ∥ frontend-dev, tech lead | Public repo with a clean history, README, MIT license, screenshots, release v1.0.0. A fresh database starts with removable demo data (banner "Remove demo data"); `make demo` runs a side copy. Done 2026-12-07. Spec `docs/superpowers/specs/2026-12-07-public-release-design.md` | |
| 8 | **Juice the design** | frontend-dev, tech lead | A new look made with Juice-1 (an AI design model): a light theme on a grey page with white cards, mint/coral for up/down, Roboto, and a "slate" dark theme; the dashboard reshaped (net worth and chart in one card, heatmap cells with both units, a class table with bars), the other pages carried over. Spike reviewed by Roma 2026-12-09. **Done 2026-12-10**: the theme switch is light/dark (following the system until a choice), heatmap cells in percent mode show only the percent. Spec `docs/superpowers/specs/2026-12-09-juice-design-design.md` | Roma picked the look from a live spike |
| 9 | **Mobile access** (later) | backend-dev, frontend-dev, tech lead | Hosting, login, responsive layout and PWA, mobile check-in | When Roma decides it's time |

---

## 8. Open questions

Resolved: bond valuation (MOEX market price without accrued interest, face value as fallback), US shares (Yahoo exchange close; blocked or delisted ones stay manual), investment portfolio composition (without the manual adjustment; all bonds included), liabilities (`liability`), folder rename, phone postponed, project language (English).

Still open (can be answered along the way; each has a default):
1. **"Interest fact"**: are coupons, dividends and deposit interest recorded before or after tax? *Default: as entered today (after they hit the account).*
2. **Snapshot day:** *default: Saturday, date can be changed.*
