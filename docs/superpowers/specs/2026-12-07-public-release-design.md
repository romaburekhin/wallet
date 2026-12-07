# Phase 7: public release with demo data

Status: for Roma's approval, 2026-12-07.

## Intent

Roma wants one GitHub repository, `romaburekhin/wallet`, that does two jobs at once:

1. **His daily tool.** He keeps running Wallet from the same checkout for his weekly and daily check-ins. His data is correct and must not be lost or touched.
2. **A public presentation of the project.** Anyone can read the code and the story of how it was built with a team of Claude Code agents, clone it, start it and immediately see a working app filled with demo data. When they are done looking, they remove the demo data **in the interface** and start tracking their own portfolio.

Roma's real figures, account and bank names, counterparties and work email must not appear anywhere in the public repository, including its history. Real tickers and ISINs may stay where they are used as market examples (Roma's choice, "soft" strictness): they say nothing about amounts.

## Goals

- A visitor runs `make up`, opens the app and sees a convincing, fully made-up portfolio: about two years of history, a plan vs actual year, interest received by category, a draft week to check in.
- A banner in demo mode offers "Remove demo data"; after a confirmation everything is wiped and the app is an empty, working tracker.
- Roma's database can never be seeded with demo data and can never be wiped by that button.
- Roma can bring up the same demo next to his live app to take screenshots (`make demo`) and remove it again with one command (`make demo-clean`).
- The repository is public with a clean history, an English README with screenshots, a license and a `v1.0.0` release.

## Non-goals

- Mixing demo rows with the user's own rows (rejected, see Approaches).
- Hosting a live demo on the internet (that belongs to phase 8, mobile access).
- Keeping the 220 development commits in the public history.
- Multi-user support, sign-up, or any change to how Roma's own check-in works.

## Anti-goals (a failure even if it works)

- A real figure, account name, counterparty or the work email visible in any file or commit of the public repo.
- Any path, button, command or migration that could seed into or wipe Roma's `wallet` database.
- Demo data that looks like Roma's portfolio scaled down: the shape, proportions, banks and currency mix must be invented, not derived from his data.

## Constraints

- Project rules in `CLAUDE.md` still hold: money is `Decimal`/`NUMERIC`, a missing FX rate is an error, categories are enums (interest categories are the existing table exception), business logic in `services/` with unit tests, the API contract changes only via the tech lead, everything in the repo in English.
- Roma's data lives only in the Postgres volume, `backups/` and `data/` (both git-ignored). None of the work below touches them; `make backup` runs before any migration on the live database.
- The live app (backend :8010, frontend :5173) hot-reloads from the main checkout, which stays on `main`.

## Approaches considered

For the demo data in a cloned repo:

1. **Demo mode for the whole database (chosen by Roma).** A fresh, empty database is seeded with demo data on first start and marked as being in demo mode. A banner offers to remove it; removal wipes all user data and leaves demo mode for good. Simple, and impossible to trigger on a database that was never a demo. Downside: anything the visitor typed on top of the demo is wiped too; the confirmation says so.
2. **A demo tag on every row.** Only tagged rows are deleted, so a visitor can add their own rows beside the demo. Rejected: a tag column in every table, and until removal the visitor's totals and charts mix real and invented numbers.
3. **A first-run choice screen** ("Explore demo data" / "Start with my own data"), then the same as 1. Not chosen: Roma wants the demo to be there when the repo is cloned.

For the history:

1. **Rewrite the existing 220 commits** (replace figures, rewrite the author). Rejected: one missed figure in an old commit would be public, and 220 commits can't be checked reliably.
2. **Start from one clean commit (chosen by Roma).** The full old history is kept as a git bundle on Roma's laptop. The GitHub repository is deleted and recreated under the same name, so no old objects remain reachable on GitHub. Later work is committed on top as usual.

## Design

### 1. Demo mode (product feature)

**State.** A single-row table `app_state` with `data_mode` (enum `fresh` | `demo` | `own`) and `demo_seeded_at`. The migration that creates it sets `own` when the database already holds any snapshot or position, else `fresh`. So Roma's database becomes `own` on migration and stays there.

| Mode | Meaning | Transitions |
| --- | --- | --- |
| `fresh` | Never used: empty and never seeded | seeding → `demo` |
| `demo` | Holds the generated demo | removal → `own` |
| `own` | The user's own data (Roma's, or a visitor's after removal) | none |

**Seeding.** On backend start, after `alembic upgrade head`, a command `python -m app.demo seed-if-fresh` seeds only when the mode is `fresh` **and** there are no snapshots and no positions; then the mode becomes `demo`. A visitor who removed the demo has mode `own` and an empty database: it is not seeded again on restart. Seeding can be switched off with `WALLET_DEMO_AUTOSEED=0`.

**Removal.** `DELETE /demo` works only in mode `demo` (else 409 with a plain message). In one transaction it deletes all snapshots (with items and revisions), positions, instruments, instrument prices, FX rates, plans, plan months and interest entries, resets income categories to the default seeded set, keeps currencies, and sets the mode to `own`. `GET /app-state` returns the mode so the frontend knows whether to show the banner.

**Generator.** `backend/app/services/demo.py`, deterministic (fixed seed), all values invented:

- Dates are relative to the day of seeding: the history ends on the last Saturday on or before today, so the demo never looks stale. The plan year is the current year.
- Persona: the one already used by the frontend mocks (`frontend/src/api/mocks/data.ts`), net worth of a few million rubles, growing with ups and downs. Neutral banks and names ("Everyday Bank", "Large Bank", "Brokerage", "Loan to Alex", "Government bond 2038", "Index fund", "Bitcoin"). The demo uses RUB, USD, EUR, CNY and GBP accounts only; the mocks' RSD and CAD accounts are not carried over (tech lead's call, agreed with Roma).
- Structure like the real data: older weeks at asset-class level (like the imported spreadsheet history), the last ~8–10 weeks with position rows, FX rates for every week, a draft for the current week, investment-portfolio flags on deposits, bonds, shares and funds, a plan with monthly contributions, interest entries in a few categories over several months.
- Instruments have made-up names and tickers that match no real security, with `price_source = manual`, so "Refresh prices" fetches nothing and the demo never depends on the network.

**Frontend.** In mode `demo` every page shows a slim banner: "You're looking at demo data." with a "Remove demo data" button. The button opens a destructive confirmation dialog that says everything in the app will be deleted, including anything added since; on success all queries are invalidated and the app lands on the dashboard's empty state. Every page must have a sensible empty state on an empty database (dashboard, history, plan, check-in start).

**Contract.** New `GET /app-state`, `DELETE /demo` and the `DataMode` enum; fixed by the tech lead before the agents start, then `make openapi`.

### 2. `make demo` for Roma

- `make demo`: creates the database `wallet_demo` in the existing Postgres, migrates it, seeds it (the mode is `fresh` there), and starts a second backend on :8011 and a frontend on :5174 against it.
- `make demo-clean`: stops them and drops `wallet_demo`. The database name is hard-coded; the command refuses any other name.
- Screenshots for the README are taken from this demo, never from :5173.

### 3. Repository cleanup (at HEAD, before the clean commit)

- `docs/PLAN.md`, `docs/data-model.md`, `.claude/agents/qa-tester.md` and the specs and plans in `docs/superpowers/`: remove Roma's real amounts, account and bank names and counterparties. The story ("replaces my Google Sheet") stays, told generically.
- Strictness is "soft" (Roma's choice): amounts, account names, bank names tied to Roma's accounts and people go; real tickers and ISINs in mocks, tests and fixtures stay as market examples; the seeded currency list and the default interest categories stay.
- The Excel importer and its scripts stay: they are part of the story, and the spreadsheet's layout is not personal data. Comments that describe Roma's own rows or values are made generic.
- **The list of real values** is generated by the tech lead, read-only, from Roma's live database: position names, institutions, counterparties, comments, and every amount above 1,000 in plain, comma- and space-grouped forms. It is written to `data/real-values.txt` (git-ignored) and reviewed by Roma. The database is only read. Every tracked file is scanned against it; each hit is fixed or confirmed as a false positive (round test numbers like `700000` are fine).
- `make test`: the golden tests need the real Excel in `data/`. They become required only when that file exists, so `make test` passes on a fresh clone; Roma's runs keep them required.
- A pre-commit guard: `.githooks/pre-commit` checks the staged diff against `data/real-values.txt`; the list never enters the repo, and without the file that check does nothing. The hook also rejects a commit whose author or committer email is not the repo identity below. `make hooks` enables it.
- **Commit identity:** `romaburekhin@gmail.com` (Roma's choice), pinned as the repo-local `user.email`, so the tech lead's and the agents' commits all use it.

### 4. Presentation

- **README** (English): what Wallet is and why it exists, screenshots (dashboard, check-in, review, plan vs actual), feature list, quick start (`make up`, open :5173, demo data, remove it), stack, and a section on how it was built: the tech-lead-and-agents workflow, contract first, worktrees and hooks, reviews, with links to `docs/PLAN-overview.md` and the specs.
- **License:** MIT (tech lead's call, Roma can change it).
- **Screenshots** in `docs/screenshots/`, from `make demo`.
- **Release:** tag `v1.0.0` with short release notes on GitHub.

### 5. Clean history and publication (last step)

1. `make backup`; save the full old history as a git bundle outside the repo (e.g. `backups/wallet-history-2026-12.bundle`, git-ignored).
2. Final scan of the tree against `data/real-values.txt`; create one orphan commit "Wallet v1.0" authored as `romaburekhin <romaburekhin@gmail.com>`; tag `v1.0.0`.
3. With Roma's explicit OK at that moment: delete the private GitHub repo `romaburekhin/wallet` and recreate it public under the same name; push `main` and the tag; check that CI passes on the public repo. Nothing else is lost: the repo has no PRs or issues, and its only other branch (`interest-entries`) is already merged.
4. Switch the local checkout to the new history; the database, `backups/`, `data/` and the running app are untouched.

## Order of work

1. Contract (tech lead), then demo mode: backend (state, migration, generator, removal, seeding command) and frontend (banner, dialog, empty states) in parallel worktrees, review, merge. Migration on the live DB after `make backup`; check that Roma's mode is `own` and nothing changed.
2. `make demo` / `make demo-clean`, the test and pre-commit changes.
3. Docs cleanup, README, license, screenshots.
4. Clean commit and publication.

## Left to the builder

- Exact demo amounts, number of positions (about 15) and the shape of the growth curve, within the persona above.
- Banner and dialog wording and layout, following the existing design.
- How the seeding command is wired into the compose command and how `make demo` runs the second backend and frontend.
- Release notes text.
