"""What the database holds (`fresh`, `demo` or `own`) and the demo removal.

Only a `fresh` database is ever seeded with demo data (see `app.services.demo`) and only a
`demo` one can be wiped here. Both take a row lock on `app_state` first, so two of them never
interleave.
"""

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import AppState
from app.schemas.app_state import AppStateRead
from app.schemas.enums import DataMode
from app.services.errors import Conflict

# The income categories every database starts with (the migration seeds the same five).
SEEDED_CATEGORIES: tuple[tuple[str, str], ...] = (
    ("Coupons", "RUB"),
    ("Dividends", "RUB"),
    ("CNY deposit", "CNY"),
    ("RUB deposit", "RUB"),
    ("Imported", "RUB"),
)

# Every table that holds user data (one TRUNCATE wipes them together). Currencies are kept.
WIPED_TABLES = (
    "plan_months",
    "plans",
    "snapshot_revisions",
    "snapshot_items",
    "snapshots",
    "fx_rates",
    "positions",
    "instrument_prices",
    "instruments",
    "interest_entries",
    "income_categories",
)


def get_state(session: Session) -> AppStateRead:
    state = session.get(AppState, 1)
    if state is None:  # the migration inserts the row; a missing one is a broken database
        raise RuntimeError("app_state has no row: run the migrations")
    return AppStateRead(data_mode=DataMode(state.data_mode), demo_seeded_at=state.demo_seeded_at)


def has_data(session: Session) -> bool:
    """True when any data table holds a row (income categories: beyond the seeded five)."""
    for table in WIPED_TABLES:
        if table == "income_categories":
            continue
        if session.execute(text(f"SELECT EXISTS (SELECT 1 FROM {table})")).scalar_one():
            return True
    seeded = [name for name, _ in SEEDED_CATEGORIES]
    return bool(
        session.execute(
            text("SELECT EXISTS (SELECT 1 FROM income_categories WHERE name <> ALL(:seeded))"),
            {"seeded": seeded},
        ).scalar_one()
    )


def lock_state(session: Session) -> AppState:
    """The state row, locked (`SELECT ... FOR UPDATE`) until the transaction ends."""
    state = session.execute(
        select(AppState)
        .where(AppState.id == 1)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if state is None:
        raise RuntimeError("app_state has no row: run the migrations")
    return state


def remove_demo(session: Session) -> None:
    """Deletes all data and sets mode `own`, in the caller's transaction (the caller commits).

    Raises `Conflict` unless the mode is `demo`."""
    state = lock_state(session)
    if state.data_mode != DataMode.DEMO:
        raise Conflict("There is no demo data to remove.")
    # One statement for all tables, so the foreign keys between them are no obstacle. No CASCADE:
    # a table that references these but is missing from the list would make this fail loudly.
    session.execute(text(f"TRUNCATE {', '.join(WIPED_TABLES)} RESTART IDENTITY"))
    for name, ccy in SEEDED_CATEGORIES:
        session.execute(
            text("INSERT INTO income_categories (name, default_ccy) VALUES (:name, :ccy)"),
            {"name": name, "ccy": ccy},
        )
    state.data_mode = DataMode.OWN.value
    state.demo_seeded_at = None
