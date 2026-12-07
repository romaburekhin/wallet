"""App state and demo removal over HTTP (made-up data)."""

from fastapi.testclient import TestClient
from sqlalchemy import text

from app.db import engine
from app.main import app
from app.models import Base
from app.services.app_state import SEEDED_CATEGORIES, WIPED_TABLES
from tests.conftest import DATA_TABLES

client = TestClient(app)

NO_DEMO = {"detail": "There is no demo data to remove."}


def _set_mode(mode: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE app_state SET data_mode = :mode, demo_seeded_at = now()"), {"mode": mode}
        )


def _counts() -> dict[str, int]:
    tables = [name.strip() for name in DATA_TABLES.split(",")] + ["income_categories"]
    with engine.connect() as conn:
        return {
            table: conn.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()
            for table in tables
        }


def _ok(response):
    assert response.status_code in (200, 201, 204), response.text
    return response


def _fill() -> None:
    """Every kind of data the removal must delete, plus what a visitor might have added."""
    cash = _ok(
        client.post(
            "/api/positions", json={"name": "Cash box", "asset_class": "bank_cash", "ccy": "RUB"}
        )
    ).json()
    old = _ok(
        client.post(
            "/api/positions", json={"name": "Old card", "asset_class": "bank_cash", "ccy": "RUB"}
        )
    ).json()
    instrument = _ok(
        client.post(
            "/api/instruments",
            json={"asset_class": "share", "ticker": "ZZZA", "name": "Zed Corp", "ccy": "USD"},
        )
    ).json()
    shares = _ok(
        client.post(
            "/api/positions",
            json={
                "name": "Zed shares",
                "asset_class": "share",
                "ccy": "USD",
                "instrument_id": instrument["id"],
            },
        )
    ).json()
    _ok(client.patch(f"/api/positions/{old['id']}", json={"is_active": False}))
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO instrument_prices (instrument_id, date, source, price, ccy,"
                " price_date) VALUES (:i, '2026-01-03', 'manual', 10, 'USD', '2026-01-02')"
            ),
            {"i": instrument["id"]},
        )
    _ok(client.put("/api/fx-rates/2026-01-03", json=[{"ccy": "USD", "rate_to_base": "90"}]))
    _ok(client.put("/api/fx-rates/2026-01-10", json=[{"ccy": "USD", "rate_to_base": "91"}]))
    for date in ("2026-01-03", "2026-01-10"):
        draft = _ok(client.post("/api/snapshots", json={"date": date})).json()
        _ok(
            client.put(
                f"/api/snapshots/{draft['id']}/items",
                json=[
                    {"position_id": cash["id"], "value_ccy": "1000"},
                    {"position_id": shares["id"], "qty": "2", "price": "10"},
                ],
            )
        )
        _ok(client.post(f"/api/snapshots/{draft['id']}/finalize"))
        if date == "2026-01-03":  # leaves a revision row behind
            _ok(client.post(f"/api/snapshots/{draft['id']}/reopen", json={"reason": "typo"}))
            _ok(client.post(f"/api/snapshots/{draft['id']}/finalize"))
    _ok(client.put("/api/fx-rates/2026-01-17", json=[{"ccy": "USD", "rate_to_base": "92"}]))
    _ok(client.post("/api/snapshots", json={"date": "2026-01-17"}))  # a draft
    _ok(
        client.put(
            "/api/plans/2026",
            json={
                "start_value": "1000",
                "annual_rate": "0.1",
                "tax_factor": "1",
                "monthly_contribution": "10",
            },
        )
    )
    _ok(
        client.put("/api/plans/2026/months/3", json={"contribution": "5", "portfolio_fact": "1200"})
    )
    rent = _ok(client.post("/api/income-categories", json={"name": "Rent", "default_ccy": "RUB"}))
    coupons = next(
        c["id"] for c in client.get("/api/income-categories").json() if c["name"] == "Coupons"
    )
    for category_id in (rent.json()["id"], coupons):
        _ok(
            client.post(
                "/api/interest-entries",
                json={
                    "date": "2026-03-10",
                    "category_id": category_id,
                    "amount": "50",
                    "ccy": "RUB",
                    "rate": None,
                    "note": None,
                },
            )
        )


def test_wiped_tables_are_every_data_table() -> None:
    expected = set(Base.metadata.tables) - {"currencies", "app_state"}
    assert expected == set(WIPED_TABLES)


def test_get_app_state() -> None:
    _set_mode("demo")
    body = client.get("/api/app-state").json()
    assert body["data_mode"] == "demo"
    assert body["demo_seeded_at"] is not None
    _set_mode("own")
    with engine.begin() as conn:
        conn.execute(text("UPDATE app_state SET demo_seeded_at = NULL"))
    assert client.get("/api/app-state").json() == {"data_mode": "own", "demo_seeded_at": None}


def test_remove_demo_refused_unless_demo() -> None:
    _fill()
    before = _counts()
    assert before["snapshots"] == 3 and before["income_categories"] == 6
    for mode in ("own", "fresh"):
        _set_mode(mode)
        response = client.delete("/api/demo")
        assert response.status_code == 409
        assert response.json() == NO_DEMO
        assert _counts() == before
        assert client.get("/api/app-state").json()["data_mode"] == mode


def test_remove_demo_wipes_user_additions() -> None:
    _fill()
    _set_mode("demo")
    with engine.connect() as conn:
        currencies = conn.execute(text("SELECT code FROM currencies ORDER BY code")).all()
        revisions = conn.execute(text("SELECT count(*) FROM snapshot_revisions")).scalar_one()
    assert revisions == 1

    response = client.delete("/api/demo")

    assert response.status_code == 204 and response.content == b""
    counts = _counts()
    assert set(counts) >= set(WIPED_TABLES) - {"income_categories"}
    assert all(n == 0 for table, n in counts.items() if table != "income_categories")
    with engine.connect() as conn:
        assert conn.execute(text("SELECT demo_seeded_at IS NULL FROM app_state")).scalar_one()
        for table in set(Base.metadata.tables) - {"currencies", "app_state", "income_categories"}:
            assert conn.execute(text(f"SELECT count(*) FROM {table}")).scalar_one() == 0
    with engine.connect() as conn:
        names = [
            row[0]
            for row in conn.execute(text("SELECT name FROM income_categories ORDER BY id")).all()
        ]
        defaults = dict(conn.execute(text("SELECT name, default_ccy FROM income_categories")).all())
        assert conn.execute(text("SELECT code FROM currencies ORDER BY code")).all() == currencies
    assert names == [name for name, _ in SEEDED_CATEGORIES]
    assert defaults == dict(SEEDED_CATEGORIES)
    assert client.get("/api/app-state").json()["data_mode"] == "own"
    # A second call is refused: the demo is gone for good.
    assert client.delete("/api/demo").status_code == 409
