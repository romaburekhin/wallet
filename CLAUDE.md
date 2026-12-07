# Wallet

Personal portfolio tracker replacing the "Wallet" Google Sheet: weekly snapshots of balances and holdings, net worth in RUB, history, plan vs actual for the investment portfolio. Single user, runs locally. The plan is in `docs/PLAN.md`.

This is also a learning project for Claude Code subagents: the main session is the tech lead/orchestrator, dev work goes to the agents in `.claude/agents/`.

## Layout

- `backend/`: FastAPI + SQLAlchemy 2 + Alembic, Python 3.12, uv. `app/{api,schemas,models,services,providers}`, tests in `backend/tests/`.
- `frontend/`: React + TypeScript + Vite. API types generated into `src/api/schema.d.ts`.
- `scripts/`: one-off tools (Excel import).
- `docs/`: `PLAN.md`, `data-model.md`, `api-contract.md`, `openapi.json` (generated contract).
- `data/`: git-ignored. The real Excel lives here. Never commit financial data.

## Commands

- `make up` / `make down`: Postgres + backend (:8010 on the host) + frontend (:5173) in Docker
- `make test`, `make lint`: run before every merge
- `make openapi`: regenerate `docs/openapi.json` and the frontend types after any API change
- `make migration m="..."`: Alembic autogenerate (review the generated file)
- `make backup`: dump the DB to `backups/`
- `make hooks`: enable the pre-commit guard; where the git-ignored `data/real-values.txt` exists it requires commits as romaburekhin@gmail.com and rejects any value from that list

If `uv` warns about `VIRTUAL_ENV` (anaconda is active in the shell), prefix commands with `VIRTUAL_ENV=`.

## Rules

- Money, quantities, prices, FX: `Decimal` / `NUMERIC`, never float. In JSON they are strings.
- A missing FX rate is an error, never 1.0.
- `asset_class` and other categories are enums (`backend/app/schemas/enums.py`), never free strings.
- Snapshots are immutable once final (edit only via reopen; a whole snapshot may be deleted); totals and breakdowns are computed from `snapshot_items`, never stored.
- Liabilities are stored negative; net worth = sum of all `value_base`.
- Business logic lives in `backend/app/services/` with unit tests; routers stay thin.
- The API contract (schemas + route signatures, `docs/openapi.json`) changes only via the tech lead.
- Everything in the repo is in English: code, comments, docs, UI labels, agent prompts and generated reports.

## Agent workflow

1. Tech lead fixes the contract for the phase (`make openapi`), then briefs agents.
2. `backend-dev` and `frontend-dev` work in parallel, each in its own git worktree, limited to their folders by a hook (`.claude/hooks/guard_paths.py`).
3. `qa-tester` writes tests that try to break the feature; it does not fix product code.
4. `code-reviewer` (read-only) and the tech lead review the diff; merge only on green `make test lint`.
5. After each phase: demo for Roma and a short retro (who did what, mistakes, token cost).
