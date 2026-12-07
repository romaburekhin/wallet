"""Price refresh rules (phase 5) against the test database, with fake providers. Made-up numbers."""

import datetime as dt
import threading
from collections.abc import Callable, Sequence
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.main import app
from app.models import Instrument, InstrumentPrice
from app.providers.prices import PriceError, PriceRequest, Quote
from app.schemas.enums import PriceRefreshStatus, PriceSource
from app.schemas.snapshot import PriceRefreshRow
from app.services.errors import Conflict
from app.services.prices import refresh_prices
from tests.conftest import FakePriceProvider
from tests.test_checkin_api import D1, _by_position, _create, _position, _put_rates, _upsert

client = TestClient(app)

Providers = dict[PriceSource, FakePriceProvider]
FRIDAY = dt.date(2026, 1, 2)  # D1 (2026-01-03) is a Saturday


def _security(
    name: str,
    ticker: str,
    ccy: str = "RUB",
    asset_class: str = "share",
    source: str = "moex",
    external_id: str | None = None,
    face_value: str | None = None,
) -> dict:
    """An instrument with a price source plus its position; returns the position."""
    payload: dict = {
        "asset_class": asset_class,
        "ticker": ticker,
        "name": name,
        "ccy": ccy,
        "price_source": source,
    }
    if source != "manual":
        payload["external_id"] = external_id or ticker
    if face_value is not None:
        payload["face_value"] = face_value
    instrument = client.post("/api/instruments", json=payload)
    assert instrument.status_code == 201, instrument.text
    return _position(
        name=name, asset_class=asset_class, ccy=ccy, instrument_id=instrument.json()["id"]
    )


def _draft(positions: list[dict], qty: str = "10", date: str = D1, **rates: str) -> int:
    """A draft on `date` where every security position holds `qty` at price 0 (still carried)."""
    if rates:
        _put_rates(date, **rates)
    draft = _create(date)
    _upsert(draft["id"], [{"position_id": p["id"], "qty": qty, "price": "0"} for p in positions])
    return draft["id"]


def _row(detail: dict, position: dict) -> dict:
    return _by_position(detail)[position["id"]]


def _detail(snapshot_id: int) -> dict:
    return client.get(f"/api/snapshots/{snapshot_id}").json()


def _refresh(
    session: Session, snapshot_id: int, providers: Providers, ids: list[int] | None = None
) -> dict[int, PriceRefreshRow]:
    rows = refresh_prices(session, snapshot_id, providers, ids)
    return {row.position_id: row for row in rows}


def test_refresh_updates_eligible_rows(session: Session, price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share], qty="4")
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers)

    assert result[share["id"]].status == PriceRefreshStatus.UPDATED
    assert result[share["id"]].source == PriceSource.MOEX
    assert result[share["id"]].price == Decimal("101.5")
    assert result[share["id"]].price_date == FRIDAY
    row = _row(_detail(snapshot_id), share)
    assert row["price"] == "101.50000000"
    assert row["price_origin"] == "moex"
    assert row["price_date"] == "2026-01-02"
    assert row["value_ccy"] == "406.0000"  # 4 x 101.5
    assert row["value_base"] == "406.0000"
    assert price_providers[PriceSource.MOEX].calls[0][0] == dt.date(2026, 1, 3)


def test_refresh_requests_use_the_instrument_currency_and_external_id(
    session: Session, price_providers: Providers
) -> None:
    fund = _security("Funds EUR", "TEUR", ccy="EUR", asset_class="fund", external_id="TEUR")
    snapshot_id = _draft([fund], EUR="100")
    price_providers[PriceSource.MOEX].quote("TEUR", "2500", "RUB", FRIDAY)

    _refresh(session, snapshot_id, price_providers)

    (_, requests), *_ = price_providers[PriceSource.MOEX].calls
    assert [(r.external_id, r.ccy, r.asset_class.value) for r in requests] == [
        ("TEUR", "EUR", "fund")
    ]
    assert not price_providers[PriceSource.YAHOO].calls  # nothing to ask Yahoo


def test_refresh_skips_manual_and_no_source(session: Session, price_providers: Providers) -> None:
    typed = _security("Typed", "TYPD")
    unmapped = _security("Unmapped", "UNMP", source="manual")
    snapshot_id = _draft([typed, unmapped])
    _upsert(snapshot_id, [{"position_id": typed["id"], "qty": "10", "price": "55"}])  # manual
    price_providers[PriceSource.MOEX].quote("TYPD", "99", "RUB", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers)

    assert result[typed["id"]].status == PriceRefreshStatus.SKIPPED_MANUAL
    assert result[typed["id"]].price == Decimal("55")
    assert result[unmapped["id"]].status == PriceRefreshStatus.NO_SOURCE
    assert result[unmapped["id"]].source is None
    detail = _detail(snapshot_id)
    assert _row(detail, typed)["price"] == "55.00000000"
    assert _row(detail, typed)["price_origin"] == "manual"
    assert _row(detail, unmapped)["price"] == "0.00000000"
    assert not price_providers[PriceSource.MOEX].calls  # no eligible row, no call


def test_refresh_position_ids_overrides_manual(
    session: Session, price_providers: Providers
) -> None:
    typed = _security("Typed", "TYPD")
    other = _security("Other", "OTHR")
    snapshot_id = _draft([typed, other])
    _upsert(snapshot_id, [{"position_id": typed["id"], "qty": "10", "price": "55"}])
    price_providers[PriceSource.MOEX].quote("TYPD", "99", "RUB", FRIDAY)
    price_providers[PriceSource.MOEX].quote("OTHR", "7", "RUB", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers, [typed["id"]])

    assert set(result) == {typed["id"]}  # only the listed row is reported and touched
    assert result[typed["id"]].status == PriceRefreshStatus.UPDATED
    detail = _detail(snapshot_id)
    assert _row(detail, typed)["price"] == "99.00000000"
    assert _row(detail, typed)["price_origin"] == "moex"
    assert _row(detail, other)["price_origin"] == "carried"


def test_refresh_converts_rub_quote_with_row_fx_rate(
    session: Session, price_providers: Providers
) -> None:
    fund = _security("Funds EUR", "TEUR", ccy="EUR", asset_class="fund")
    snapshot_id = _draft([fund], qty="4", EUR="100")
    price_providers[PriceSource.MOEX].quote("TEUR", "2500", "RUB", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers)

    assert result[fund["id"]].status == PriceRefreshStatus.UPDATED
    assert result[fund["id"]].price == Decimal("25")
    message = result[fund["id"]].message
    assert message is not None
    assert "RUB" in message
    assert "100" in message
    row = _row(_detail(snapshot_id), fund)
    assert row["price"] == "25.00000000"
    assert row["value_ccy"] == "100.0000"
    assert row["value_base"] == "10000.0000"
    assert row["price_origin"] == "moex"


def test_conversion_rounds_half_up_to_eight_places(
    session: Session, price_providers: Providers
) -> None:
    fund = _security("Funds EUR", "TEUR", ccy="EUR", asset_class="fund")
    snapshot_id = _draft([fund], EUR="3")
    price_providers[PriceSource.MOEX].quote("TEUR", "2", "RUB", FRIDAY)  # 2 / 3 = 0.666...

    _refresh(session, snapshot_id, price_providers)

    assert _row(_detail(snapshot_id), fund)["price"] == "0.66666667"


def test_refresh_currency_mismatch_fails(session: Session, price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    other = _security("Boeing", "BA", ccy="USD", source="yahoo")
    snapshot_id = _draft([share, other], USD="90")
    price_providers[PriceSource.MOEX].quote("GAZP", "50", "USD", FRIDAY)  # RUB row, USD quote
    price_providers[PriceSource.YAHOO].quote("BA", "50", "EUR", FRIDAY)  # USD row, EUR quote

    result = _refresh(session, snapshot_id, price_providers)

    for position in (share, other):
        message = result[position["id"]].message
        assert result[position["id"]].status == PriceRefreshStatus.FAILED
        assert message is not None
        assert "currency" in message
    detail = _detail(snapshot_id)
    assert _row(detail, share)["price"] == "0.00000000"
    assert _row(detail, share)["price_origin"] == "carried"
    assert _row(detail, other)["price"] == "0.00000000"


def test_refresh_face_value_fallback(session: Session, price_providers: Providers) -> None:
    bond = _security("Bond 2030", "RU000A0TEST1", asset_class="bond", face_value="1000")
    snapshot_id = _draft([bond], qty="2")
    price_providers[PriceSource.MOEX].quote(
        "RU000A0TEST1", "500", "RUB", FRIDAY, face_value=Decimal("500"), at_face_value=True
    )

    result = _refresh(session, snapshot_id, price_providers)

    assert result[bond["id"]].status == PriceRefreshStatus.UPDATED
    row = _row(_detail(snapshot_id), bond)
    assert row["price_origin"] == "face_value"
    assert row["price"] == "500.00000000"
    assert row["value_ccy"] == "1000.0000"
    session.expire_all()
    instrument = session.get(Instrument, bond["instrument_id"])
    assert instrument is not None
    assert instrument.face_value == Decimal("500")


def test_traded_bond_updates_the_instrument_face_value(
    session: Session, price_providers: Providers
) -> None:
    bond = _security("Bond 2030", "RU000A0TEST1", asset_class="bond", face_value="1000")
    snapshot_id = _draft([bond])
    price_providers[PriceSource.MOEX].quote(
        "RU000A0TEST1", "492.5", "RUB", FRIDAY, face_value=Decimal("500")
    )

    _refresh(session, snapshot_id, price_providers)

    assert _row(_detail(snapshot_id), bond)["price_origin"] == "moex"
    session.expire_all()
    instrument = session.get(Instrument, bond["instrument_id"])
    assert instrument is not None
    assert instrument.face_value == Decimal("500")


def test_refresh_uses_cache(session: Session, price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("GAZP", "101.5", "RUB", FRIDAY)

    first = _refresh(session, snapshot_id, price_providers)
    second = _refresh(session, snapshot_id, price_providers)

    assert first[share["id"]].status == PriceRefreshStatus.UPDATED
    assert second[share["id"]].status == PriceRefreshStatus.UNCHANGED
    assert len(moex.calls) == 1  # the second refresh never reached the provider
    cached = session.scalars(select(InstrumentPrice)).all()
    assert [(c.date, c.source, c.price, c.ccy, c.price_date) for c in cached] == [
        (dt.date(2026, 1, 3), PriceSource.MOEX, Decimal("101.5"), "RUB", FRIDAY)
    ]


def test_cache_serves_use_auto_price_after_a_typed_edit(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("GAZP", "101.5", "RUB", FRIDAY)
    _refresh(session, snapshot_id, price_providers)
    _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "1"}])

    result = _refresh(session, snapshot_id, price_providers, [share["id"]])

    assert result[share["id"]].status == PriceRefreshStatus.UPDATED
    assert len(moex.calls) == 1
    assert _row(_detail(snapshot_id), share)["price"] == "101.50000000"


def test_unchanged_price_still_records_the_origin(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "101.5"}])
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers, [share["id"]])

    assert result[share["id"]].status == PriceRefreshStatus.UNCHANGED
    row = _row(_detail(snapshot_id), share)
    assert (row["price_origin"], row["price_date"]) == ("moex", "2026-01-02")


def test_provider_error_fails_only_that_row(session: Session, price_providers: Providers) -> None:
    good = _security("Gazprom", "GAZP")
    bad = _security("Delisted", "GONE")
    snapshot_id = _draft([good, bad])
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers)

    assert result[good["id"]].status == PriceRefreshStatus.UPDATED
    assert result[bad["id"]].status == PriceRefreshStatus.FAILED
    assert result[bad["id"]].message == "no quote for GONE"
    assert result[bad["id"]].price == Decimal("0")
    assert _row(_detail(snapshot_id), bad)["price_origin"] == "carried"


def test_non_positive_quote_fails_never_stores_zero(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "5"}])
    price_providers[PriceSource.MOEX].quote("GAZP", "0", "RUB", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers, [share["id"]])

    assert result[share["id"]].status == PriceRefreshStatus.FAILED
    assert _row(_detail(snapshot_id), share)["price"] == "5.00000000"


def test_source_without_a_provider_fails_its_rows(session: Session) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])

    result = _refresh(session, snapshot_id, {})

    message = result[share["id"]].message
    assert result[share["id"]].status == PriceRefreshStatus.FAILED
    assert message is not None
    assert "moex" in message


def test_origin_follows_the_source(session: Session, price_providers: Providers) -> None:
    coin = _security("Bitcoin", "BTC", ccy="USD", asset_class="crypto", source="coingecko")
    us_share = _security("Boeing", "BA", ccy="USD", source="yahoo")
    snapshot_id = _draft([coin, us_share], USD="90")
    price_providers[PriceSource.COINGECKO].quote("BTC", "60000", "USD", dt.date(2026, 1, 3))
    price_providers[PriceSource.YAHOO].quote("BA", "150.25", "USD", FRIDAY)

    _refresh(session, snapshot_id, price_providers)

    detail = _detail(snapshot_id)
    assert _row(detail, coin)["price_origin"] == "coingecko"
    assert _row(detail, coin)["price_date"] == "2026-01-03"
    assert _row(detail, us_share)["price_origin"] == "yahoo"
    assert _row(detail, us_share)["price_date"] == "2026-01-02"
    assert _row(detail, us_share)["value_base"] == "135225.0000"  # 10 x 150.25 x 90


# --- cache staleness ------------------------------------------------------------------------


def test_today_or_future_date_is_never_cached(session: Session, price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share], date="2099-01-04")  # not past yet: the close may still change
    moex = price_providers[PriceSource.MOEX]
    moex.quote("GAZP", "101.5", "RUB", FRIDAY)

    _refresh(session, snapshot_id, price_providers)
    second = _refresh(session, snapshot_id, price_providers)

    assert len(moex.calls) == 2  # asked again, nothing was served from a cache
    assert second[share["id"]].status == PriceRefreshStatus.UNCHANGED
    assert session.scalars(select(InstrumentPrice)).all() == []


@pytest.mark.parametrize("kind", ["normal", "at_face_value", "price_date_is_date"])
def test_yesterday_is_never_cached(
    session: Session,
    price_providers: Providers,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
) -> None:
    # A quote dated yesterday is not always final (an unsettled close, a source day that differs
    # from the Moscow day, a face value labelled before the row is published): ask again.
    monkeypatch.setattr("app.services.prices.moscow_today", lambda: dt.date(2026, 6, 10))
    bond = _security("Bond 2030", "RU000A0TEST1", asset_class="bond", face_value="1000")
    snapshot_id = _draft([bond], date="2026-06-09")
    moex = price_providers[PriceSource.MOEX]
    if kind == "at_face_value":
        moex.quote(
            "RU000A0TEST1",
            "500",
            "RUB",
            dt.date(2026, 6, 9),
            face_value=Decimal("500"),
            at_face_value=True,
        )
    else:
        quote_day = dt.date(2026, 6, 9) if kind == "price_date_is_date" else dt.date(2026, 6, 8)
        moex.quote("RU000A0TEST1", "101.5", "RUB", quote_day)

    _refresh(session, snapshot_id, price_providers)
    _refresh(session, snapshot_id, price_providers)

    assert len(moex.calls) == 2
    assert session.scalars(select(InstrumentPrice)).all() == []


def test_two_days_back_is_cached_and_read_on_the_next_refresh(
    session: Session, price_providers: Providers, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.services.prices.moscow_today", lambda: dt.date(2026, 6, 10))
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share], date="2026-06-08")
    moex = price_providers[PriceSource.MOEX]
    moex.quote("GAZP", "101.5", "RUB", dt.date(2026, 6, 5))

    _refresh(session, snapshot_id, price_providers)
    second = _refresh(session, snapshot_id, price_providers)

    assert len(moex.calls) == 1  # the second refresh was served from the cache
    assert second[share["id"]].status == PriceRefreshStatus.UNCHANGED
    assert len(session.scalars(select(InstrumentPrice)).all()) == 1


def test_changing_source_id_or_currency_clears_the_instrument_cache(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)
    _refresh(session, snapshot_id, price_providers)
    url = f"/api/instruments/{share['instrument_id']}"

    assert client.patch(url, json={"name": "Gazprom PJSC"}).status_code == 200
    session.expire_all()
    assert len(session.scalars(select(InstrumentPrice)).all()) == 1  # a rename keeps the cache

    assert client.patch(url, json={"external_id": "GAZP2"}).status_code == 200
    session.expire_all()
    assert session.scalars(select(InstrumentPrice)).all() == []


def test_changing_the_instrument_currency_clears_the_cache(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share], USD="90")
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)
    _refresh(session, snapshot_id, price_providers)

    response = client.patch(f"/api/instruments/{share['instrument_id']}", json={"ccy": "USD"})

    assert response.status_code == 200, response.text
    session.expire_all()
    assert session.scalars(select(InstrumentPrice)).all() == []


# --- quote validation -----------------------------------------------------------------------


def test_invalid_quotes_fail_their_rows_and_are_not_cached(
    session: Session, price_providers: Providers
) -> None:
    sur = _security("Sur", "SUR1")
    zero = _security("Zero", "ZERO")
    tiny = _security("Tiny", "TINY")
    huge = _security("Huge", "HUGE")
    nan = _security("Nan", "NANN")
    flt = _security("Float", "FLTT")
    good = _security("Good", "GOOD")
    coin = _security("Bitcoin", "BTC", ccy="USD", asset_class="crypto", source="coingecko")
    snapshot_id = _draft([sur, zero, tiny, huge, nan, flt, good, coin], USD="90")
    moex = price_providers[PriceSource.MOEX]
    moex.quote("SUR1", "10", "SUR", FRIDAY)
    moex.quote("ZERO", "0", "RUB", FRIDAY)
    moex.quote("TINY", "0.000000004", "RUB", FRIDAY)  # rounds to 0 at 8 places
    moex.quote("HUGE", "1E+20", "RUB", FRIDAY)
    moex.quote("NANN", "NaN", "RUB", FRIDAY)
    moex.quotes["FLTT"] = Quote(
        price=1.5,  # type: ignore[arg-type]
        ccy="RUB",
        price_date=FRIDAY,
        source=PriceSource.MOEX,
    )
    moex.quote("GOOD", "10", "RUB", FRIDAY)
    price_providers[PriceSource.COINGECKO].quote("BTC", "60000", "USD", FRIDAY)

    result = _refresh(session, snapshot_id, price_providers)

    for bad in (sur, zero, tiny, huge, nan, flt):
        assert result[bad["id"]].status == PriceRefreshStatus.FAILED, bad["name"]
    assert result[good["id"]].status == PriceRefreshStatus.UPDATED
    assert result[coin["id"]].status == PriceRefreshStatus.UPDATED
    session.expire_all()
    cached = {c.instrument_id for c in session.scalars(select(InstrumentPrice))}
    assert cached == {good["instrument_id"], coin["instrument_id"]}


def test_bad_face_value_fails_the_row(session: Session, price_providers: Providers) -> None:
    bond = _security("Bond", "RU000A0TEST1", asset_class="bond")
    snapshot_id = _draft([bond])
    price_providers[PriceSource.MOEX].quote(
        "RU000A0TEST1", "500", "RUB", FRIDAY, face_value=Decimal("1E+20")
    )

    result = _refresh(session, snapshot_id, price_providers)

    assert result[bond["id"]].status == PriceRefreshStatus.FAILED


def test_long_quote_is_rounded_and_a_second_refresh_is_unchanged(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    price_providers[PriceSource.MOEX].quote("GAZP", "101.123456785", "RUB", FRIDAY)

    first = _refresh(session, snapshot_id, price_providers)
    second = _refresh(session, snapshot_id, price_providers)

    assert first[share["id"]].status == PriceRefreshStatus.UPDATED
    assert _row(_detail(snapshot_id), share)["price"] == "101.12345679"
    assert second[share["id"]].status == PriceRefreshStatus.UNCHANGED


# --- face value -----------------------------------------------------------------------------


def test_reopened_week_does_not_overwrite_the_face_value(
    session: Session, price_providers: Providers
) -> None:
    bond = _security("Bond 2030", "RU000A0TEST1", asset_class="bond", face_value="1000")
    snapshot_id = _draft([bond])
    client.post(f"/api/snapshots/{snapshot_id}/finalize")
    client.post(f"/api/snapshots/{snapshot_id}/reopen", json={"reason": "check"})
    price_providers[PriceSource.MOEX].quote(
        "RU000A0TEST1", "492.5", "RUB", FRIDAY, face_value=Decimal("500")
    )

    result = _refresh(session, snapshot_id, price_providers, [bond["id"]])

    assert result[bond["id"]].status == PriceRefreshStatus.UPDATED
    session.expire_all()
    instrument = session.get(Instrument, bond["instrument_id"])
    assert instrument is not None
    assert instrument.face_value == Decimal("1000")


def test_sources_are_fetched_in_parallel(session: Session, price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    coin = _security("Bitcoin", "BTC", ccy="USD", asset_class="crypto", source="coingecko")
    snapshot_id = _draft([share, coin], USD="90")
    moex = price_providers[PriceSource.MOEX]
    coingecko = price_providers[PriceSource.COINGECKO]
    moex.quote("GAZP", "101.5", "RUB", FRIDAY)
    coingecko.quote("BTC", "60000", "USD", FRIDAY)
    # Each fetch waits for the other: they can only both finish if they run at the same time
    # (sequential calls would hit the barrier timeout and fail their rows).
    barrier = threading.Barrier(2, timeout=5)
    providers = {
        **price_providers,
        PriceSource.MOEX: _EditingProvider(moex, barrier.wait),
        PriceSource.COINGECKO: _EditingProvider(coingecko, barrier.wait),
    }

    result = _refresh(session, snapshot_id, providers)

    assert result[share["id"]].status == PriceRefreshStatus.UPDATED
    assert result[coin["id"]].status == PriceRefreshStatus.UPDATED


# --- races with the editor ------------------------------------------------------------------


class _EditingProvider(FakePriceProvider):
    """Runs `action` (a request through the API) while the refresh waits for the provider."""

    def __init__(self, inner: FakePriceProvider, action: Callable[[], None]) -> None:
        super().__init__(inner.source)
        self.quotes = inner.quotes
        self.action = action

    def fetch(
        self, requests: Sequence[PriceRequest], date: dt.date
    ) -> dict[int, Quote | PriceError]:
        self.action()
        return super().fetch(requests, date)


def test_a_price_typed_during_the_fetch_survives(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("GAZP", "101.5", "RUB", FRIDAY)

    def type_price() -> None:
        _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "55"}])

    providers = {**price_providers, PriceSource.MOEX: _EditingProvider(moex, type_price)}

    result = _refresh(session, snapshot_id, providers)

    assert result[share["id"]].status == PriceRefreshStatus.SKIPPED_MANUAL
    row = _row(_detail(snapshot_id), share)
    assert (row["price"], row["price_origin"]) == ("55.00000000", "manual")


def test_a_date_change_during_the_fetch_is_a_conflict(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("GAZP", "101.5", "RUB", FRIDAY)

    def move_the_week() -> None:
        response = client.patch(f"/api/snapshots/{snapshot_id}", json={"date": "2026-01-04"})
        assert response.status_code == 200, response.text

    providers = {**price_providers, PriceSource.MOEX: _EditingProvider(moex, move_the_week)}

    with pytest.raises(Conflict, match="date changed"):
        refresh_prices(session, snapshot_id, providers)

    assert _row(_detail(snapshot_id), share)["price_origin"] == "carried"


def test_a_source_change_during_the_fetch_fails_the_row(
    session: Session, price_providers: Providers
) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    moex = price_providers[PriceSource.MOEX]
    moex.quote("GAZP", "101.5", "RUB", FRIDAY)

    def switch_source() -> None:
        response = client.patch(
            f"/api/instruments/{share['instrument_id']}",
            json={"price_source": "yahoo", "external_id": "GAZP"},
        )
        assert response.status_code == 200, response.text

    providers = {**price_providers, PriceSource.MOEX: _EditingProvider(moex, switch_source)}

    result = _refresh(session, snapshot_id, providers)

    assert result[share["id"]].status == PriceRefreshStatus.FAILED
    assert "source changed" in (result[share["id"]].message or "")
    assert _row(_detail(snapshot_id), share)["price_origin"] == "carried"
