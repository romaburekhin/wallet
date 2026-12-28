"""Bond maturity / put / call dates: next key date, PATCH rules, refresh and backfill.

Made-up instruments and dates; "today" is pinned.
"""

import datetime as dt
import threading
import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import refresh_bond_dates
from app.db import engine
from app.main import app
from app.providers.prices import BondDates
from app.schemas.enums import BondDateKind, PriceRefreshStatus, PriceSource
from app.services import bond_dates
from app.services.bond_dates import next_key_date
from tests.conftest import FakePriceProvider
from tests.test_checkin_api import _upsert
from tests.test_prices_service import FRIDAY, _detail, _draft, _refresh, _row, _security

client = TestClient(app)

Providers = dict[PriceSource, FakePriceProvider]
TODAY = dt.date(2026, 6, 15)


def d(value: str | None) -> dt.date | None:
    return None if value is None else dt.date.fromisoformat(value)


def dates(maturity: str | None = None, put: str | None = None, call: str | None = None):
    return BondDates(maturity=d(maturity), put=d(put), call=d(call))


@pytest.fixture(autouse=True)
def _today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bond_dates, "moscow_today", lambda: TODAY)


def _instrument(
    ticker: str = "TBOND",
    asset_class: str = "bond",
    source: str = "moex",
    external_id: str | None = None,
) -> dict:
    payload: dict = {
        "asset_class": asset_class,
        "ticker": ticker,
        "name": f"Test {ticker}",
        "ccy": "RUB",
        "price_source": source,
    }
    if source != "manual":
        payload["external_id"] = external_id or ticker
    response = client.post("/api/instruments", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def _get(instrument_id: int) -> dict:
    return client.get(f"/api/instruments/{instrument_id}").json()


def _patch(instrument_id: int, **body: object):
    return client.patch(f"/api/instruments/{instrument_id}", json=body)


def _triple(row: dict) -> tuple:
    return row["maturity_date"], row["put_date"], row["call_date"]


def _store(instrument_id: int, maturity=None, put=None, call=None, manual=False) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE instruments SET maturity_date = :m, put_date = :p, call_date = :c,"
                " dates_manual = :manual WHERE id = :id"
            ),
            {"m": d(maturity), "p": d(put), "c": d(call), "manual": manual, "id": instrument_id},
        )


# --- next key date ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("maturity", "put", "call", "expected"),
    [
        (None, None, None, (None, None)),
        ("2030-01-01", None, None, ("2030-01-01", "maturity")),
        ("2030-01-01", "2027-01-01", "2028-01-01", ("2027-01-01", "put")),
        ("2030-01-01", "2028-01-01", "2027-01-01", ("2027-01-01", "call")),
        ("2030-01-01", "2026-06-15", None, ("2026-06-15", "put")),  # today counts
        ("2026-06-15", None, None, ("2026-06-15", "maturity")),
        ("2030-01-01", "2026-06-14", None, ("2030-01-01", "maturity")),  # yesterday's put
        ("2027-01-01", "2027-01-01", "2027-01-01", ("2027-01-01", "maturity")),
        (None, "2027-01-01", "2027-01-01", ("2027-01-01", "put")),
        ("2026-06-14", "2025-01-01", "2025-02-01", ("2026-06-14", "maturity")),  # redeemed
        (None, "2025-01-01", "2025-02-01", (None, None)),  # perpetual, options passed
        ("2025-01-01", None, "2027-01-01", ("2027-01-01", "call")),
    ],
)
def test_next_key_date(maturity, put, call, expected) -> None:
    result = next_key_date(d(maturity), d(put), d(call), TODAY)

    day, kind = expected
    assert result == (d(day), None if kind is None else BondDateKind(kind))


def test_every_instrument_endpoint_fills_the_next_date() -> None:
    created = _instrument()
    assert (created["next_date"], created["next_date_kind"]) == (None, None)
    assert created["dates_manual"] is False

    patched = _patch(created["id"], maturity_date="2030-01-01", put_date="2027-03-01").json()
    listed = client.get("/api/instruments").json()[0]

    for row in (patched, _get(created["id"]), listed):
        assert (row["next_date"], row["next_date_kind"]) == ("2027-03-01", "put")


# --- PATCH -----------------------------------------------------------------------------------


@pytest.mark.parametrize("field", ["maturity_date", "put_date", "call_date"])
def test_patching_any_date_marks_the_dates_manual(field: str) -> None:
    bond = _instrument()

    body = _patch(bond["id"], **{field: "2030-01-01"}).json()

    assert body[field] == "2030-01-01"
    assert body["dates_manual"] is True


def test_clearing_a_date_is_manual_too() -> None:
    bond = _instrument()
    _store(bond["id"], put="2027-01-01")

    body = _patch(bond["id"], put_date=None).json()

    assert (body["put_date"], body["dates_manual"]) == (None, True)


def test_explicit_dates_manual_wins() -> None:
    bond = _instrument()

    body = _patch(bond["id"], maturity_date="2030-01-01", dates_manual=False).json()

    assert (body["maturity_date"], body["dates_manual"]) == ("2030-01-01", False)


def test_handing_dates_back_keeps_them_until_the_refresh() -> None:
    bond = _instrument()
    _patch(bond["id"], maturity_date="2030-01-01")

    body = _patch(bond["id"], dates_manual=False).json()

    assert (body["maturity_date"], body["dates_manual"]) == ("2030-01-01", False)


def test_an_unrelated_patch_leaves_dates_and_flag() -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2030-01-01")

    body = _patch(bond["id"], name="Renamed", isin="RU000TEST001").json()

    assert (body["maturity_date"], body["dates_manual"]) == ("2030-01-01", False)


def test_dates_manual_null_is_rejected() -> None:
    assert _patch(_instrument()["id"], dates_manual=None).status_code == 422


def test_dates_on_a_non_bond_are_rejected() -> None:
    share = _instrument("TSHARE", asset_class="share")

    response = _patch(share["id"], maturity_date="2030-01-01", name="Changed")

    assert response.status_code == 422, response.text
    assert _get(share["id"])["name"] == "Test TSHARE"
    assert _patch(share["id"], maturity_date=None).status_code == 200


def test_the_database_rejects_dates_on_a_non_bond() -> None:
    share = _instrument("TSHARE", asset_class="share")

    with pytest.raises(IntegrityError, match="bond_dates_only_on_bonds"):
        _store(share["id"], put="2030-01-01")


@pytest.mark.parametrize(
    "change",
    [{"external_id": "OTHER"}, {"price_source": "yahoo"}],
    ids=["other-id", "other-source"],
)
def test_pointing_elsewhere_clears_fetched_dates(change: dict) -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2030-01-01", put="2027-01-01", call="2028-01-01")

    body = _patch(bond["id"], **change).json()

    assert _triple(body) == (None, None, None)
    assert body["dates_manual"] is False


@pytest.mark.parametrize(
    "to_manual",
    [{"price_source": "manual"}, {"price_source": "manual", "external_id": None}],
    ids=["id-kept", "id-dropped"],
)
def test_a_round_trip_through_manual_keeps_the_dates(to_manual: dict) -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2025-01-01", put="2024-01-01")  # redeemed: MOEX forgot it

    manual = _patch(bond["id"], **to_manual).json()
    back = _patch(bond["id"], price_source="moex", external_id="TBOND").json()

    for body in (manual, back):
        assert _triple(body) == ("2025-01-01", "2024-01-01", None)


def test_returning_from_manual_to_another_id_clears() -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2030-01-01")
    _patch(bond["id"], price_source="manual")

    body = _patch(bond["id"], price_source="moex", external_id="OTHER").json()

    assert body["maturity_date"] is None


def test_pointing_elsewhere_keeps_manual_dates() -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2030-01-01", manual=True)

    body = _patch(bond["id"], external_id="OTHER").json()

    assert (body["maturity_date"], body["dates_manual"]) == ("2030-01-01", True)


def test_handing_back_while_pointing_elsewhere_clears() -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2030-01-01", manual=True)

    body = _patch(bond["id"], external_id="OTHER", dates_manual=False).json()

    assert (body["maturity_date"], body["dates_manual"]) == (None, False)


def test_pointing_elsewhere_with_dates_keeps_what_was_sent() -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2030-01-01", put="2027-01-01")

    body = _patch(bond["id"], external_id="OTHER", maturity_date="2031-01-01").json()

    assert _triple(body) == ("2031-01-01", "2027-01-01", None)
    assert body["dates_manual"] is True


def test_resending_the_same_source_and_id_keeps_dates() -> None:
    bond = _instrument()
    _store(bond["id"], maturity="2030-01-01")

    body = _patch(bond["id"], price_source="moex", external_id=" TBOND ").json()

    assert body["maturity_date"] == "2030-01-01"


def _wait_for_a_blocked_backend() -> None:
    query = text(
        "SELECT count(*) FROM pg_stat_activity"
        " WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    for _ in range(200):
        with engine.connect() as conn:
            if conn.execute(query).scalar_one():
                return
        time.sleep(0.02)
    raise AssertionError("the PATCH never waited for the lock")


def test_patch_does_not_deadlock_with_a_refresh_holding_the_instrument() -> None:
    """A refresh caching a quote holds KEY SHARE on the instrument (the foreign key) and then
    locks it to write dates. A PATCH of a unique column must wait before taking any lock."""
    bond = _instrument()
    responses: list = []
    patching = threading.Thread(
        target=lambda: responses.append(_patch(bond["id"], ticker="TMOVED"))
    )
    lock = "SELECT id FROM instruments WHERE id = :id FOR "
    with engine.connect() as refresh, refresh.begin():
        refresh.execute(text(lock + "KEY SHARE"), {"id": bond["id"]})
        patching.start()
        _wait_for_a_blocked_backend()
        refresh.execute(text(lock + "NO KEY UPDATE"), {"id": bond["id"]})
    patching.join(timeout=10)

    assert [response.status_code for response in responses] == [200]


# --- refresh ---------------------------------------------------------------------------------


def _bond_position(ticker: str = "TBOND", **kwargs: object) -> dict:
    return _security(f"Test {ticker}", ticker, asset_class="bond", face_value="1000", **kwargs)


def test_refresh_stores_dates(session: Session, price_providers: Providers) -> None:
    bond = _bond_position()
    snapshot_id = _draft([bond])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("TBOND", "1001", "RUB", FRIDAY, face_value=None)
    moex.bond_dates["TBOND"] = dates("2030-01-01", put="2027-01-01")

    result = _refresh(session, snapshot_id, price_providers)

    assert result[bond["id"]].status == PriceRefreshStatus.UPDATED
    assert moex.bond_dates_calls == [["TBOND"]]
    stored = _get(bond["instrument_id"])
    assert _triple(stored) == ("2030-01-01", "2027-01-01", None)
    assert stored["dates_manual"] is False


def test_refresh_replaces_all_three_dates(session: Session, price_providers: Providers) -> None:
    bond = _bond_position()
    _store(bond["instrument_id"], maturity="2029-01-01", put="2025-01-01", call="2028-01-01")
    snapshot_id = _draft([bond])
    price_providers[PriceSource.MOEX].bond_dates["TBOND"] = dates("2030-01-01")

    _refresh(session, snapshot_id, price_providers)

    assert _triple(_get(bond["instrument_id"])) == ("2030-01-01", None, None)


def test_refresh_keeps_dates_of_a_bond_not_returned(
    session: Session, price_providers: Providers
) -> None:
    bond = _bond_position()
    _store(bond["instrument_id"], maturity="2025-01-01")
    snapshot_id = _draft([bond])

    _refresh(session, snapshot_id, price_providers)

    assert _get(bond["instrument_id"])["maturity_date"] == "2025-01-01"


def test_refresh_skips_manual_dates_shares_and_other_sources(
    session: Session, price_providers: Providers
) -> None:
    typed = _bond_position("TYPED")
    _store(typed["instrument_id"], maturity="2029-01-01", manual=True)
    share = _security("Test share", "TSHARE")
    other = _bond_position("TOTHER", source="manual")
    snapshot_id = _draft([typed, share, other])
    moex = price_providers[PriceSource.MOEX]
    moex.bond_dates = {key: dates("2035-01-01") for key in ("TYPED", "TSHARE", "TOTHER")}

    _refresh(session, snapshot_id, price_providers)

    assert moex.bond_dates_calls == []
    assert _get(typed["instrument_id"])["maturity_date"] == "2029-01-01"


def test_refresh_covers_hand_typed_rows(session: Session, price_providers: Providers) -> None:
    bond = _bond_position()
    snapshot_id = _draft([bond])
    _upsert(snapshot_id, [{"position_id": bond["id"], "qty": "10", "price": "999"}])
    moex = price_providers[PriceSource.MOEX]
    moex.bond_dates["TBOND"] = dates("2030-01-01")

    result = _refresh(session, snapshot_id, price_providers)

    assert result[bond["id"]].status == PriceRefreshStatus.SKIPPED_MANUAL
    assert moex.calls == []
    assert _get(bond["instrument_id"])["maturity_date"] == "2030-01-01"


def test_refresh_of_listed_rows_covers_only_them(
    session: Session, price_providers: Providers
) -> None:
    first = _bond_position("TFIRST")
    second = _bond_position("TSECOND")
    snapshot_id = _draft([first, second])
    moex = price_providers[PriceSource.MOEX]

    _refresh(session, snapshot_id, price_providers, [second["id"]])

    assert moex.bond_dates_calls == [["TSECOND"]]


def test_refresh_fetches_dates_even_with_cached_quotes(
    session: Session, price_providers: Providers
) -> None:
    bond = _bond_position()
    snapshot_id = _draft([bond])  # an old week: its quotes are cached
    moex = price_providers[PriceSource.MOEX]
    moex.quote("TBOND", "1001", "RUB", FRIDAY)
    _refresh(session, snapshot_id, price_providers)
    moex.bond_dates["TBOND"] = dates("2030-01-01")

    _refresh(session, snapshot_id, price_providers, [bond["id"]])

    assert len(moex.calls) == 1
    assert _get(bond["instrument_id"])["maturity_date"] == "2030-01-01"


@pytest.mark.parametrize("error", [RuntimeError("boom"), ValueError("bad")])
def test_refresh_survives_a_date_failure(
    session: Session, price_providers: Providers, monkeypatch, error: Exception
) -> None:
    bond = _bond_position()
    _store(bond["instrument_id"], maturity="2029-01-01")
    snapshot_id = _draft([bond])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("TBOND", "1001", "RUB", FRIDAY)
    moex.bond_dates_error = error

    logged: list[str] = []
    monkeypatch.setattr(
        bond_dates.logger, "exception", lambda message, *args: logged.append(message)
    )

    result = _refresh(session, snapshot_id, price_providers)

    assert result[bond["id"]].status == PriceRefreshStatus.UPDATED
    assert logged == ["Could not fetch bond dates"]
    assert _get(bond["instrument_id"])["maturity_date"] == "2029-01-01"


def test_a_database_error_while_storing_dates_keeps_the_prices(
    session: Session, price_providers: Providers, monkeypatch: pytest.MonkeyPatch
) -> None:
    bond = _bond_position()
    _store(bond["instrument_id"], maturity="2029-01-01")
    snapshot_id = _draft([bond])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("TBOND", "1001", "RUB", FRIDAY)
    moex.bond_dates["TBOND"] = dates("2030-01-01")
    real_apply = bond_dates.apply

    def write_then_fail(db: Session, wanted, found) -> int:
        real_apply(db, wanted, found)
        db.execute(text("SELECT 1 / 0"))
        return 0

    monkeypatch.setattr(bond_dates, "apply", write_then_fail)

    result = _refresh(session, snapshot_id, price_providers)

    assert result[bond["id"]].status == PriceRefreshStatus.UPDATED
    assert _row(_detail(snapshot_id), bond)["price"] == "1001.00000000"
    assert _get(bond["instrument_id"])["maturity_date"] == "2029-01-01"


def test_refresh_ignores_an_unusable_answer(session: Session, price_providers: Providers) -> None:
    bond = _bond_position()
    _store(bond["instrument_id"], maturity="2029-01-01")
    snapshot_id = _draft([bond])
    price_providers[PriceSource.MOEX].bond_dates["TBOND"] = BondDates(
        maturity="2030-13-99",  # type: ignore[arg-type]
        put=None,
        call=None,
    )

    _refresh(session, snapshot_id, price_providers)

    assert _get(bond["instrument_id"])["maturity_date"] == "2029-01-01"


@pytest.mark.parametrize(
    ("change", "value"), [("dates_manual", True), ("external_id", "MOVED")], ids=["typed", "moved"]
)
def test_refresh_rechecks_the_instrument_before_writing(
    session: Session, price_providers: Providers, change: str, value: object
) -> None:
    bond = _bond_position()
    snapshot_id = _draft([bond])
    moex = price_providers[PriceSource.MOEX]

    def edited_meanwhile(secids):
        with engine.begin() as conn:
            conn.execute(
                text(f"UPDATE instruments SET {change} = :value WHERE id = :id"),
                {"value": value, "id": bond["instrument_id"]},
            )
        return {"TBOND": dates("2030-01-01")}

    moex.fetch_bond_dates = edited_meanwhile  # type: ignore[method-assign]

    _refresh(session, snapshot_id, price_providers)

    assert _get(bond["instrument_id"])["maturity_date"] is None


def test_dates_are_fetched_alongside_prices(session: Session, price_providers: Providers) -> None:
    bond = _bond_position()
    snapshot_id = _draft([bond])
    moex = price_providers[PriceSource.MOEX]
    both = threading.Barrier(2, timeout=5)
    plain_fetch = moex.fetch
    met: list[str] = []

    def fetch(requests, date):
        both.wait()
        met.append("prices")
        return plain_fetch(requests, date)

    def fetch_dates(secids):
        both.wait()
        met.append("dates")
        return {}

    moex.fetch = fetch  # type: ignore[method-assign]
    moex.fetch_bond_dates = fetch_dates  # type: ignore[method-assign]

    _refresh(session, snapshot_id, price_providers)

    assert sorted(met) == ["dates", "prices"]


def test_a_provider_without_bond_dates_still_refreshes(
    session: Session, price_providers: Providers
) -> None:
    class PricesOnly:
        source = PriceSource.MOEX

        def fetch(self, requests, date):
            return {}

    bond = _bond_position()
    snapshot_id = _draft([bond])

    result = _refresh(session, snapshot_id, {PriceSource.MOEX: PricesOnly()})

    assert result[bond["id"]].status == PriceRefreshStatus.FAILED


# --- backfill --------------------------------------------------------------------------------


def test_backfill_updates_every_eligible_bond_and_prints_counts(
    session: Session, price_providers: Providers, capsys
) -> None:
    held = _instrument("THELD")  # no position and no snapshot needed
    gone = _instrument("TGONE")
    typed = _instrument("TTYPED")
    _instrument("TSHARE", asset_class="share")
    _instrument("THAND", source="manual")
    _store(gone["id"], maturity="2025-01-01")
    _store(typed["id"], maturity="2029-01-01", manual=True)
    moex = price_providers[PriceSource.MOEX]
    moex.bond_dates = {"THELD": dates("2030-01-01"), "TTYPED": dates("2035-01-01")}

    assert refresh_bond_dates.main(moex) == 0

    assert moex.bond_dates_calls == [["TGONE", "THELD"]]
    assert _get(held["id"])["maturity_date"] == "2030-01-01"
    assert _get(gone["id"])["maturity_date"] == "2025-01-01"
    assert _get(typed["id"])["maturity_date"] == "2029-01-01"
    out = capsys.readouterr().out
    assert out.strip() == (
        "Bond dates: 2 eligible, 1 returned by MOEX, 1 changed, 1 not returned (kept as stored)."
    )
    assert "THELD" not in out


def test_backfill_with_no_bonds(price_providers: Providers, capsys) -> None:
    assert refresh_bond_dates.main(price_providers[PriceSource.MOEX]) == 0

    assert price_providers[PriceSource.MOEX].bond_dates_calls == []
    assert "0 eligible" in capsys.readouterr().out
