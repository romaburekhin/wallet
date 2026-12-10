# Wallet

A personal portfolio tracker that replaced my "Wallet" Google Sheet. Once a week I update balances, quantities and prices in a short check-in, and Wallet shows my net worth in rubles, its history since 2024, where the money sits, and how the investment portfolio is doing against the yearly plan.

It runs locally, for one person. It is also a learning project: almost all of the code was written by a small team of Claude Code subagents, with the main session acting as tech lead.

![Dashboard](docs/screenshots/dashboard.png)

## What it does

- **Weekly check-in.** A step-by-step wizard: exchange rates (CBR, one click), then one block at a time (bank and cash, deposits, receivables and liabilities, shares, bonds, funds, crypto), then interest received and a review before you finalize the week. Each row shows last week's value and the change; prices for Russian securities, US shares and crypto are fetched from MOEX, Yahoo Finance and CoinGecko, and prices you type yourself are never overwritten.
- **Dashboard.** Net worth with week, month and year-to-date changes, a weekly change heatmap, changes by asset class, breakdowns by class and by currency, in RUB, USD or EUR. An Invest mode shows the investment portfolio on its own.
- **History.** Every week is stored in full and never changes once final (it can be reopened). Totals are always computed from the stored rows, so they can't drift.
- **Plan vs actual.** A yearly plan (target return, monthly contributions, tax) against the real portfolio month by month, plus interest received by category.

| Check-in | Review |
| --- | --- |
| ![Check-in](docs/screenshots/checkin.png) | ![Review](docs/screenshots/review.png) |

![Plan vs actual](docs/screenshots/plan.png)

There are three themes: light and dark follow the system until you pick one in Settings, and Classic is a light theme in the violet colours of the first design.

| Dark | Classic |
| --- | --- |
| ![Dashboard, dark theme](docs/screenshots/dashboard-dark.png) | ![Dashboard, Classic theme](docs/screenshots/dashboard-classic.png) |

## Try it

You need Docker and `make`.

```bash
git clone https://github.com/romaburekhin/wallet.git
cd wallet
make up          # Postgres, API (:8010) and the app (http://localhost:5173)
```

The first start fills the empty database with a made-up demo portfolio, so there is something to look at. When you're done, click **Remove demo data** in the banner at the top: everything is deleted and you start with an empty tracker of your own. The demo never comes back by itself after that.

To look at the demo next to your own data, `make demo` starts a second copy on http://localhost:5174 with its own database, and `make demo-clean` removes it.

Other commands: `make test`, `make lint`, `make backup` (dumps the database to `backups/`), `make down`.

## How it's built

- **Backend:** Python 3.12, FastAPI, SQLAlchemy 2, Alembic, Postgres 17, pytest. Money is `Decimal` / `NUMERIC` end to end and travels as strings in JSON; a missing exchange rate is an error, never 1.0.
- **Frontend:** React 19, TypeScript, Vite, Tailwind, TanStack Query, Recharts. API types are generated from the backend's OpenAPI schema.
- **Data model:** a snapshot per week with every position's quantity, price, FX rate and value; asset classes are a fixed enum; liabilities are stored negative, so net worth is just the sum. See [docs/data-model.md](docs/data-model.md).

## Built with a team of agents

The main Claude Code session worked as tech lead: it wrote the plan and the API contract, briefed the agents, reviewed their work and merged it. The agents are defined in [.claude/agents/](.claude/agents/):

- `backend-dev` and `frontend-dev` work in parallel, each in its own git worktree, limited to their folders by a hook ([.claude/hooks/guard_paths.py](.claude/hooks/guard_paths.py));
- `qa-tester` writes tests that try to break a feature and never fixes product code;
- `code-reviewer` is read-only and reviews each branch with fresh eyes before it is merged.

The contract comes first: the tech lead fixes the OpenAPI schema for a phase, and both developers build against it (the frontend on typed mocks until the backend is ready). Nothing is merged without green tests, a review, and a demo to me as the product owner.

The phases, from the spreadsheet import to this release, are on one page in [docs/PLAN-overview.md](docs/PLAN-overview.md); the full plan is [docs/PLAN.md](docs/PLAN.md), and the larger features have their design and plan in [docs/superpowers/](docs/superpowers/).

## License

[MIT](LICENSE)
