"""GET /api/fx-rates/series: one rate per snapshot date, backfilled from the CBR once."""

import datetime as dt
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db import SessionLocal
from app.main import app
from app.models import FxRate
from app.providers.cbr import CbrUnavailable
from app.schemas.enums import FxSource
from app.services import fx_series
from tests.conftest import FakeFxProvider
from tests.test_checkin_api import D1, D2, D3, _create, _finalize, _position, _put_rates

client = TestClient(app)


def _series(ccy: str = "USD"):
    return client.get("/api/fx-rates/series", params={"ccy": ccy})


def _weeks() -> None:
    """Two final weeks and a draft; D2 and D3 got USD copied from D1 (CBR is down by default)."""
    _position(name="Bank USD", ccy="USD")
    _put_rates(D1, USD="90")
    _finalize(_create(D1)["id"])
    _finalize(_create(D2)["id"])
    _create(D3)


def test_backfills_missing_dates_and_persists(
    session: Session, fx_provider: FakeFxProvider
) -> None:
    _weeks()
    session.execute(delete(FxRate).where(FxRate.date.in_([dt.date.fromisoformat(D3)])))
    session.commit()
    fx_provider.error = None
    fx_provider.rates = {"USD": Decimal("95")}
    calls_before = len(fx_provider.calls)

    response = _series()
    assert response.status_code == 200, response.text
    points = response.json()
    assert [p["date"] for p in points] == [D1, D2, D3]  # oldest first, draft included
    assert [p["rate_to_base"] for p in points] == ["90.00000000", "90.00000000", "95.00000000"]
    assert [p["source"] for p in points] == ["manual", "manual", "cbr"]
    assert [p["rate_date"] for p in points] == [D1, D2, D3]  # exact points
    assert len(fx_provider.calls) == calls_before + 1
    assert fx_provider.calls[-1][0] == dt.date.fromisoformat(D3)

    again = _series()
    assert again.json() == points
    assert len(fx_provider.calls) == calls_before + 1  # pure DB read now


def test_cbr_failure_uses_nearest_earlier_rate_without_storing(session: Session) -> None:
    _weeks()
    session.add(
        FxRate(
            date=dt.date.fromisoformat(D1),
            ccy="EUR",
            rate_to_base=Decimal(100),
            source=FxSource.MANUAL,
        )
    )
    session.commit()
    points = _series("EUR").json()
    assert [p["date"] for p in points] == [D1, D2, D3]
    assert {p["rate_to_base"] for p in points} == {"100.00000000"}
    assert all(p["source"] == "manual" for p in points)
    assert [p["rate_date"] for p in points] == [D1, D1, D1]  # approximate points
    assert session.scalars(select(FxRate).where(FxRate.ccy == "EUR")).all().__len__() == 1


def test_cbr_failure_with_no_earlier_rate_uses_nearest_later() -> None:
    _position(name="Cash")
    _finalize(_create(D1)["id"])
    _put_rates(D2, USD="91")
    _create(D2)
    points = _series().json()
    assert [(p["date"], p["rate_to_base"], p["rate_date"]) for p in points] == [
        (D1, "91.00000000", D2),
        (D2, "91.00000000", D2),
    ]


def test_base_and_unknown_currency_are_422() -> None:
    assert _series("RUB").status_code == 422
    assert _series("ZZZ").status_code == 422


def test_no_snapshots_gives_empty_list() -> None:
    assert _series().json() == []


def _day(text: str) -> dt.date:
    return dt.date.fromisoformat(text)


def _weeks_without_rates_after_d1(session: Session) -> None:
    _weeks()
    session.execute(delete(FxRate).where(FxRate.date.in_([_day(D2), _day(D3)])))
    session.commit()


def _stored_dates(session: Session) -> set[dt.date]:
    session.rollback()
    return set(session.scalars(select(FxRate.date).where(FxRate.ccy == "USD")))


def test_failure_stops_further_calls_and_keeps_progress(
    session: Session, fx_provider: FakeFxProvider
) -> None:
    _weeks_without_rates_after_d1(session)
    fx_provider.by_date = {_day(D2): Decimal(95), _day(D3): CbrUnavailable("down")}
    calls_before = len(fx_provider.calls)
    points = _series().json()
    assert len(fx_provider.calls) == calls_before + 2
    # D2 was fetched and stored; D3 fell back to it, approximate, keeping its cbr source.
    assert _stored_dates(session) == {_day(D1), _day(D2)}
    last = points[-1]
    assert (last["date"], last["rate_date"], last["source"]) == (D3, D2, "cbr")
    assert last["rate_to_base"] == "95.00000000"


def test_first_failure_leaves_the_rest_unreached(
    session: Session, fx_provider: FakeFxProvider
) -> None:
    _weeks_without_rates_after_d1(session)
    fx_provider.by_date = {_day(D2): CbrUnavailable("down"), _day(D3): Decimal(95)}
    calls_before = len(fx_provider.calls)
    points = _series().json()
    assert len(fx_provider.calls) == calls_before + 1  # D3 was never tried
    assert [p["rate_date"] for p in points] == [D1, D1, D1]
    assert _stored_dates(session) == {_day(D1)}
    # Retried on the next call.
    fx_provider.by_date = {_day(D2): Decimal(93), _day(D3): Decimal(95)}
    assert [p["rate_date"] for p in _series().json()] == [D1, D2, D3]


def test_answer_without_the_currency_does_not_stop_the_loop(
    session: Session, fx_provider: FakeFxProvider
) -> None:
    _weeks_without_rates_after_d1(session)
    fx_provider.by_date = {_day(D2): None, _day(D3): Decimal(95)}
    calls_before = len(fx_provider.calls)
    points = _series().json()
    assert len(fx_provider.calls) == calls_before + 2
    assert [p["rate_date"] for p in points] == [D1, D1, D3]
    assert _stored_dates(session) == {_day(D1), _day(D3)}


class _RacingProvider(FakeFxProvider):
    """Another writer stores the rate for the date while the CBR request is in flight."""

    def fetch_rates(self, date, currencies):  # type: ignore[no-untyped-def]
        with SessionLocal() as other:
            other.add(
                FxRate(date=date, ccy="USD", rate_to_base=Decimal(77), source=FxSource.MANUAL)
            )
            other.commit()
        return super().fetch_rates(date, currencies)


def test_a_rate_stored_meanwhile_wins(session: Session) -> None:
    _weeks_without_rates_after_d1(session)
    racing = _RacingProvider()
    racing.by_date = {_day(D2): Decimal(95), _day(D3): Decimal(96)}
    points = fx_series.rate_series(session, racing, "USD")
    assert [(str(p.rate_to_base), p.source.value) for p in points[1:]] == [
        ("77.00000000", "manual"),
        ("77.00000000", "manual"),
    ]


def test_budget_exhaustion_stops_the_backfill(
    session: Session, fx_provider: FakeFxProvider
) -> None:
    _weeks_without_rates_after_d1(session)
    fx_provider.by_date = {_day(D2): Decimal(95), _day(D3): Decimal(96)}
    ticks = iter(range(0, 1000, 10))  # every clock read advances 10 s; budget 15 s
    calls_before = len(fx_provider.calls)
    points = fx_series.rate_series(
        session, fx_provider, "USD", monotonic=lambda: float(next(ticks)), budget=15.0
    )
    assert len(fx_provider.calls) == calls_before + 1
    assert [p.rate_date.isoformat() for p in points] == [D1, D2, D2]


def test_dates_from_today_on_are_not_backfilled(
    session: Session, fx_provider: FakeFxProvider
) -> None:
    _weeks_without_rates_after_d1(session)
    fx_provider.by_date = {_day(D2): Decimal(95), _day(D3): Decimal(96)}
    calls_before = len(fx_provider.calls)
    points = fx_series.rate_series(session, fx_provider, "USD", today=lambda: _day(D3))
    assert len(fx_provider.calls) == calls_before + 1
    assert [p.rate_date.isoformat() for p in points] == [D1, D2, D2]
