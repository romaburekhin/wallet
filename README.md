# Wallet

A personal portfolio tracker. Once a week you update balances, quantities and prices in a short check-in, and Wallet shows your net worth, how it has changed, where the money sits, and how the investment portfolio is doing against a yearly plan.

> [!NOTE]
> **Everything you see here is demo data.** The figures in the screenshots below are made up. A fresh install starts with the same made-up demo portfolio, so you can click around right away; one button removes it and you start with an empty tracker of your own.

Wallet runs locally, for one person, with net worth in rubles (and views in USD and EUR). It is also a learning project: almost all of the code was written by a small team of Claude Code subagents, with the main session acting as tech lead.

![Dashboard with demo data](docs/screenshots/dashboard.png)

## Quick start

You need Docker and `make`.

```bash
git clone https://github.com/romaburekhin/wallet.git
cd wallet
make up          # Postgres, API (:8010) and the app (http://localhost:5173)
```

Open http://localhost:5173. A banner at the top says you're looking at demo data. When you're ready to use your own, click **Remove demo data**: the demo is deleted and never comes back by itself.

| Command | What it does |
| --- | --- |
| `make up` / `make down` | Start or stop the app |
| `make demo` / `make demo-clean` | Run a second copy with demo data on http://localhost:5174, next to your own, or remove it |
| `make backup` | Dump the database to `backups/` |
| `make test` / `make lint` | Run the tests and linters |

## What it does

**Weekly check-in.** A step-by-step wizard: exchange rates from the Central Bank of Russia in one click, then one block at a time (bank and cash, deposits, receivables and liabilities, shares, bonds, funds, crypto), then interest received and a review before you finalize the week. Each row shows last week's value and the change. Prices are fetched from MOEX, Yahoo Finance and CoinGecko, and a price you type yourself is never overwritten.

| Check-in | Review |
| --- | --- |
| ![Check-in with demo data](docs/screenshots/checkin.png) | ![Review with demo data](docs/screenshots/review.png) |

**Dashboard.** Net worth with week, month and year-to-date changes; a waterfall of what moved it over a week, a month, 3 or 6 months or the year, class by class (or a table of all periods); a weekly change heatmap; and breakdowns by class and by currency. An Invest mode shows the investment portfolio on its own, where a class opens into the assets that drove it.

**History.** Every week is stored in full and never changes once final (it can be reopened for edits). Totals are always computed from the stored rows, so they can't drift.

**Plan vs actual.** A yearly plan (target return, monthly contributions, tax) against the real portfolio month by month, plus interest received by category.

![Plan vs actual with demo data](docs/screenshots/plan.png)

**Themes.** Light and dark follow the system until you pick one in Settings; Classic is a light theme in the violet colours of the first design.

| Dark | Classic |
| --- | --- |
| ![Dashboard, dark theme](docs/screenshots/dashboard-dark.png) | ![Dashboard, Classic theme](docs/screenshots/dashboard-classic.png) |

## How it's built

- **Backend:** Python 3.12, FastAPI, SQLAlchemy 2, Alembic, Postgres 17, pytest.
- **Frontend:** React 19, TypeScript, Vite, Tailwind, TanStack Query, Recharts. API types are generated from the backend's OpenAPI schema.
- **Data model:** one snapshot per week with every position's quantity, price, exchange rate and value. Asset classes are a fixed list, and liabilities are stored negative, so net worth is just the sum. See [docs/data-model.md](docs/data-model.md).
- **Money:** `Decimal` / `NUMERIC` end to end, sent as strings in JSON. A missing exchange rate is an error, never a silent 1.0.

## Built with a team of agents

The main Claude Code session worked as tech lead: it wrote the plan and the API contract, briefed the agents, reviewed their work and merged it. The agents are defined in [.claude/agents/](.claude/agents/):

- `backend-dev` and `frontend-dev` work in parallel, each in its own git worktree, limited to their folders by a hook ([.claude/hooks/guard_paths.py](.claude/hooks/guard_paths.py));
- `qa-tester` writes tests that try to break a feature and never fixes product code;
- `code-reviewer` is read-only and reviews each branch with fresh eyes before it is merged.

The contract comes first: the tech lead fixes the OpenAPI schema for a phase, and both developers build against it (the frontend on typed mocks until the backend is ready). Nothing is merged without green tests, a review, and a demo to the product owner.

All phases are on one page in [docs/PLAN-overview.md](docs/PLAN-overview.md). The full plan is [docs/PLAN.md](docs/PLAN.md), and the larger features have their design and plan in [docs/superpowers/](docs/superpowers/).

## License

[MIT](LICENSE)
