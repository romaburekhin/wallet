import datetime as dt
import os
from collections.abc import Collection, Iterator, Sequence
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy.engine import make_url

# Point the app at the test database BEFORE any `app` module is imported.
TEST_DATABASE_URL = os.environ.get(
    "WALLET_TEST_DATABASE_URL", "postgresql+psycopg://wallet:wallet@localhost:5432/wallet_test"
)
if not (make_url(TEST_DATABASE_URL).database or "").endswith("_test"):
    pytest.exit("Refusing to run tests against a non-test database", returncode=2)
os.environ["WALLET_DATABASE_URL"] = TEST_DATABASE_URL

from alembic.config import Config  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from alembic import command  # noqa: E402
from app.api.deps import get_fx_provider, get_price_providers  # noqa: E402
from app.db import SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.providers.cbr import CbrUnavailable, RateQuote  # noqa: E402
from app.providers.prices import (  # noqa: E402
    BondDates,
    PriceError,
    PriceProviderUnavailable,
    PriceRequest,
    Quote,
)
from app.schemas.enums import PriceSource  # noqa: E402

BACKEND_DIR = Path(__file__).resolve().parents[1]

# Everything except `currencies` (seeded by the migration).
DATA_TABLES = (
    "plan_months, plans, snapshot_revisions, snapshot_items, snapshots, fx_rates, "
    "positions, instrument_prices, instruments, interest_entries"
)
# Income categories the migration seeds; a test may add more, which are removed after it.
SEEDED_CATEGORIES = ("Coupons", "Dividends", "CNY deposit", "RUB deposit", "Imported")


@pytest.fixture(scope="session", autouse=True)
def _migrated_database() -> Iterator[None]:
    """Apply Alembic migrations once per session on a clean schema."""
    with engine.begin() as conn:
        # Second guard, on the live connection: never drop a schema outside a *_test database.
        if not conn.execute(text("SELECT current_database()")).scalar_one().endswith("_test"):
            pytest.exit("Connected database is not a *_test database", returncode=2)
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
    command.upgrade(Config(str(BACKEND_DIR / "alembic.ini")), "head")
    with engine.begin() as conn:  # a fresh empty schema migrates to `fresh`; tests start at `own`
        conn.execute(text("UPDATE app_state SET data_mode = 'own', demo_seeded_at = NULL"))
    yield


@pytest.fixture(autouse=True)
def _clean_tables() -> Iterator[None]:
    yield
    with engine.begin() as conn:
        conn.execute(text(f"TRUNCATE {DATA_TABLES} RESTART IDENTITY CASCADE"))
        conn.execute(
            text("DELETE FROM income_categories WHERE name <> ALL(:seeded)"),
            {"seeded": list(SEEDED_CATEGORIES)},
        )
        # The row stays; the default for tests is `own` (nothing seeds or wipes by accident).
        reset = conn.execute(text("UPDATE app_state SET data_mode = 'own', demo_seeded_at = NULL"))
        assert reset.rowcount == 1, "app_state must hold exactly one row"


@pytest.fixture
def session() -> Iterator[Session]:
    with SessionLocal() as db_session:
        yield db_session


class FakeFxProvider:
    """Stands in for the CBR: serves `rates` for any date, or fails with `error`."""

    def __init__(self, rates: dict[str, Decimal] | None = None, error: Exception | None = None):
        self.rates = rates or {}
        self.error = error
        self.calls: list[tuple[dt.date, list[str]]] = []
        # Per-date behaviour that wins over `rates` / `error`: a Decimal serves that rate for
        # every requested currency, an Exception is raised, None answers without any currency.
        self.by_date: dict[dt.date, Decimal | Exception | None] = {}

    def fetch_rates(self, date: dt.date, currencies: Collection[str]) -> RateQuote:
        self.calls.append((date, sorted(currencies)))
        if date in self.by_date:
            outcome = self.by_date[date]
            if isinstance(outcome, Exception):
                raise outcome
            wanted = sorted(set(currencies))
            if outcome is None:
                return RateQuote(date, {}, wanted)
            return RateQuote(date, {ccy: outcome for ccy in wanted}, [])
        if self.error is not None:
            raise self.error
        wanted = set(currencies)
        rates = {ccy: self.rates[ccy] for ccy in wanted if ccy in self.rates}
        return RateQuote(date, rates, sorted(wanted - set(rates)))


@pytest.fixture(autouse=True)
def fx_provider() -> Iterator[FakeFxProvider]:
    """No test touches the network. By default the CBR is "down" (the app falls back to
    copying the latest known rates); tests set `fx_provider.rates` / `.error` to change that."""
    fake = FakeFxProvider(error=CbrUnavailable("CBR is down in tests"))
    app.dependency_overrides[get_fx_provider] = lambda: fake
    yield fake
    app.dependency_overrides.pop(get_fx_provider, None)


class FakePriceProvider:
    """Stands in for one price source: serves `quotes` by external_id, or is down with `error`."""

    def __init__(self, source: PriceSource):
        self.source = source
        self.quotes: dict[str, Quote | PriceError] = {}
        self.error: Exception | None = None
        self.calls: list[tuple[dt.date, list[PriceRequest]]] = []
        # Bond dates by external_id; an id that is absent is "not returned".
        self.bond_dates: dict[str, BondDates] = {}
        self.bond_dates_error: Exception | None = None
        self.bond_dates_calls: list[list[str]] = []

    def fetch_bond_dates(self, secids: Sequence[str]) -> dict[str, BondDates]:
        self.bond_dates_calls.append(sorted(secids))
        if self.bond_dates_error is not None:
            raise self.bond_dates_error
        return {secid: self.bond_dates[secid] for secid in secids if secid in self.bond_dates}

    def fetch(
        self, requests: Sequence[PriceRequest], date: dt.date
    ) -> dict[int, Quote | PriceError]:
        self.calls.append((date, list(requests)))
        if self.error is not None:
            raise self.error
        return {
            request.instrument_id: self.quotes.get(
                request.external_id, PriceError(f"no quote for {request.external_id}")
            )
            for request in requests
        }

    def quote(
        self, external_id: str, price: str, ccy: str, price_date: dt.date, **extra: object
    ) -> None:
        self.quotes[external_id] = Quote(
            price=Decimal(price), ccy=ccy, price_date=price_date, source=self.source, **extra
        )

    def go_down(self, message: str = "source is down") -> None:
        self.error = PriceProviderUnavailable(message)


@pytest.fixture(autouse=True)
def price_providers() -> Iterator[dict[PriceSource, FakePriceProvider]]:
    """No test touches the network: the three sources are fakes; tests fill `.quotes`."""
    fakes = {
        source: FakePriceProvider(source)
        for source in (PriceSource.MOEX, PriceSource.COINGECKO, PriceSource.YAHOO)
    }
    app.dependency_overrides[get_price_providers] = lambda: fakes
    yield fakes
    app.dependency_overrides.pop(get_price_providers, None)
