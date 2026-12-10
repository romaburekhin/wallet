# Wallet plan: overview

A one-page map of [the full plan](PLAN.md): each chapter and phase in one sentence. The details, decisions and data model are in the full plan; each later phase has its own spec and plan in `docs/superpowers/`.

**Goal:** replace the "Wallet" Google Sheet with a local app: a 10–15 minute weekly check-in of balances and prices, net worth in rubles with its history, and plan vs actual for the investment portfolio. It is also a learning project for working with a team of Claude Code subagents.

Status: ✅ done · 🟡 in progress · ⬜ not started

## Chapters

- **What we're building and why**: today's spreadsheet process, what went wrong in the earlier Streamlit attempt, the four things the app must show, and what it deliberately leaves out (budgeting, every transaction, other users).
- **Decisions**: the answers fixed before the build: scope, input model (balances only, no cash flows), laptop first, automatic prices, FastAPI + React, which positions count as the investment portfolio.
- **Architecture**: React SPA → FastAPI → Postgres in Docker, money as `Decimal`/`NUMERIC` only, API types generated from OpenAPI as the contract between the agents.
- **Data model**: a snapshot is stored in full and never changes once final; every total is computed from its rows. Asset classes are a fixed list, liabilities are stored negative, and the spreadsheet history is imported at class level.
- **Screens**: dashboard, the weekly check-in wizard, history, plan vs actual; the "Cloud" look Roma chose after phase 1.
- **Agent team**: the main session as tech lead, `backend-dev` and `frontend-dev` in parallel worktrees, `qa-tester` writing tests only, a read-only `code-reviewer`; Roma reviews the product, not the code.
- **Phases**: the table below.
- **Open questions**: two small ones with defaults (interest before or after tax, which weekday a snapshot is).

## Phases

| #   | Phase | In one sentence | Status |
| --- | --- | --- | --- |
| 0   | Foundation | Repo, Docker, CLAUDE.md, the agent definitions, the data model and a first API contract. | ✅ |
| 1   | Core + import | Database and migrations, the spreadsheet import with a data-quality report and a reconciliation test, the app shell on mocks. **Checkpoint:** Roma sees his data and picks the look. | ✅ |
| 2   | Weekly check-in | A draft week copied from the last one, balances and prices typed in a grid, review, then Finalize. | ✅ |
| 2.5 | Check-in, round 2 | CBR exchange rates fetched automatically, editing positions and instruments, history per asset class. | ✅ |
| 2.6 | Feedback round | Columns that fit a laptop screen, inline rename, changing the draft's date, biggest changes and a net worth trend on Review, % mode and RUB/USD/EUR switch on the dashboard. | ✅ |
| 2.7 | Polish | Numbers grouped with spaces as you type, a fixed class order and colours, a "Changes by asset class" card. | ✅ |
| 3   | Dashboard and history | Net worth with week, month and year-to-date changes, a weekly change heatmap, changes by asset class, breakdowns by class and currency. | ✅ |
| 4   | Plan vs actual | The 2026 and 2027 plans imported from the sheet and compared month by month with the real portfolio. **MVP done.** | ✅ |
| 4.1 | Plan feedback | Each week remembers which positions were in the investment portfolio; the portfolio as a line on the main chart; bars or lines on the Plan page. | ✅ |
| 4.2 | Invest mode | An All / Invest switch on the dashboard: the investment portfolio's own chart, heatmap per asset and breakdown by asset. | ✅ |
| 4.3–4.6 | Layout rounds | Review card order, large changes highlighted instead of listed as issues, the Positions page folded into the check-in grid, a final week can be deleted, a compact Plan table. | ✅ |
| 4.7 | Formulas | Spreadsheet-style `=…` formulas in plan cells and check-in inputs, with Undo for plan edits. | ✅ |
| 5   | Auto prices | One "Refresh prices" button: MOEX for Russian shares, bonds and funds, CoinGecko for crypto, Yahoo for US shares; typed prices are never overwritten. Built by three provider agents in parallel. | ✅ |
| 5.1–5.6 | Check-in by blocks | The check-in split into steps by block (Bank & Cash … Crypto), a sortable grid with a Change column, bank rename, price source suggestions, the invest share of net worth. | ✅ |
| 5.7 | Live prices for today | A check-in dated today uses the current price (Yahoo's open session, MOEX's daily candle), and MOEX's new certificate is trusted for MOEX only. | ✅ |
| 6   | Switch-over | Daily check-ins in the app alongside the sheet, reconciling the totals; then the sheet is frozen. | ✅ Done 2026-12-07 |
| 6.1 | Interest received as entries | Each month's interest is a list of payouts by category instead of one growing formula, with a month dialog and a year summary by category. | ✅ |
| 6.2 | Check-in polish | FX rate changes, last week's price under each price, an Interest step before Review with a monthly chart, each block's change vs last week, the Change sort fixed for foreign currencies, two decimals in chart tooltips. | ✅ |
| 7   | GitHub publication | A public repo with a clean history, README, screenshots and a v1.0.0 release; a fresh install starts with made-up demo data that one button removes. | ✅ Done 2026-12-07 |
| 8   | Juice the design | A new look made with the Juice-1 design model: a crisper light theme with mint and coral, a "slate" dark theme, a reshaped dashboard, carried over to every page. | ✅ |
| 9   | Mobile access | Hosting, login, a phone layout and a mobile check-in, when Roma decides it's time. | ⬜ |

Rows 2.5–2.7, 4.1–4.7, 5.1–5.7 and 6.2 are feedback rounds after Roma's demos; most of them are folded into one row in the full plan.

## Ideas (not planned yet)

| Idea | In one sentence | Where it came from |
| --- | --- | --- |
| Compare two snapshots | Pick any two weeks and see what changed between them, row by row. | Full plan, screens; deferred by Roma in phase 3 |
| Position history | A chart of one position's value over time. | Full plan, screens; deferred by Roma in phase 3 |
| Settings screen | Currencies, price sources and ticker mapping in one place instead of inline in the check-in. | Full plan, screens |
