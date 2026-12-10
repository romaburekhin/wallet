.PHONY: up down logs test lint openapi migration backup hooks demo demo-clean

up:            ## start db + backend + frontend (http://localhost:5173)
	docker compose up --build -d

down:
	docker compose down

logs:
	docker compose logs -f backend frontend

# The golden tests compare against the owner's real spreadsheet: required only when it is present.
GOLDEN := $(if $(wildcard data/Wallet.xlsx),WALLET_REQUIRE_GOLDEN=1,)

test:          ## backend tests (golden ones only with data/Wallet.xlsx) + frontend typecheck and unit tests
	cd backend && $(GOLDEN) uv run pytest -q
	cd frontend && npm run -s typecheck && npm run -s test

lint:
	cd backend && uv run ruff check . && uv run ruff format --check .
	cd frontend && npm run -s lint

openapi:       ## regenerate the API contract and the frontend types from it
	cd backend && uv run python -m app.export_openapi
	cd frontend && npm run -s gen:api

migration:     ## make migration m="add positions"
	docker compose exec backend alembic revision --autogenerate -m "$(m)"

STAMP := $(shell date +%Y%m%d-%H%M)
BACKUP_DIR ?= backups

backup:        ## dump the database to backups/ (or BACKUP_DIR=...); a failed or empty dump leaves no file
	mkdir -p "$(BACKUP_DIR)"
	docker compose exec -T db pg_dump -U wallet wallet > "$(BACKUP_DIR)/.wallet-$(STAMP).tmp" && test -s "$(BACKUP_DIR)/.wallet-$(STAMP).tmp" \
		|| { rm -f "$(BACKUP_DIR)/.wallet-$(STAMP).tmp"; echo "backup failed" >&2; exit 1; }
	mv "$(BACKUP_DIR)/.wallet-$(STAMP).tmp" "$(BACKUP_DIR)/wallet-$(STAMP).sql"
	@echo "saved to $(BACKUP_DIR)/wallet-$(STAMP).sql"

hooks:         ## enable the pre-commit guard (repo identity, no real values)
	git config core.hooksPath .githooks

# Fixed name: these targets never touch any other database.
override DEMO_DB := wallet_demo

demo:          ## a second copy of the app with demo data on http://localhost:5174 (its own database)
	docker compose up -d --wait db
	printf '%s\n' "SELECT 'CREATE DATABASE $(DEMO_DB)' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='$(DEMO_DB)')\gexec" | docker compose exec -T db psql -U wallet -d postgres
	docker compose --profile demo up --build -d demo-backend demo-frontend
	@echo "demo: http://localhost:5174 (remove it with make demo-clean)"

demo-clean:    ## stop the demo copy and drop its database
	docker compose --profile demo rm -sf demo-backend demo-frontend
	docker compose exec -T db psql -U wallet -d postgres -c "DROP DATABASE IF EXISTS $(DEMO_DB) WITH (FORCE)"
