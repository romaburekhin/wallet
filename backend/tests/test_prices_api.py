"""POST /api/snapshots/{id}/prices/refresh (made-up numbers)."""

import datetime as dt

from fastapi.testclient import TestClient

from app.main import app
from app.schemas.enums import PriceSource
from tests.conftest import FakePriceProvider
from tests.test_checkin_api import _finalize, _upsert
from tests.test_prices_service import FRIDAY, _detail, _draft, _row, _security

client = TestClient(app)

Providers = dict[PriceSource, FakePriceProvider]


def _post(snapshot_id: int, body: dict | None = None):
    return client.post(f"/api/snapshots/{snapshot_id}/prices/refresh", json=body)


def test_refresh_returns_snapshot_and_rows(price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    unmapped = _security("Unmapped", "UNMP", source="manual")
    snapshot_id = _draft([share, unmapped])
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)

    response = client.post(f"/api/snapshots/{snapshot_id}/prices/refresh")  # no body at all

    assert response.status_code == 200, response.text
    body = response.json()
    assert {r["position_id"]: r["status"] for r in body["rows"]} == {
        share["id"]: "updated",
        unmapped["id"]: "no_source",
    }
    updated = next(r for r in body["rows"] if r["position_id"] == share["id"])
    assert updated["source"] == "moex"
    assert updated["price"] == "101.50000000"
    assert updated["price_date"] == "2026-01-02"
    row = _row(body["snapshot"], share)
    assert (row["price"], row["price_origin"]) == ("101.50000000", "moex")


def test_refresh_with_position_ids_body(price_providers: Providers) -> None:
    first = _security("Gazprom", "GAZP")
    second = _security("Sber", "SBER")
    snapshot_id = _draft([first, second])
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)
    price_providers[PriceSource.MOEX].quote("SBER", "300", "RUB", FRIDAY)

    response = _post(snapshot_id, {"position_ids": [second["id"]]})

    assert [r["position_id"] for r in response.json()["rows"]] == [second["id"]]
    detail = _detail(snapshot_id)
    assert _row(detail, first)["price_origin"] == "carried"
    assert _row(detail, second)["price_origin"] == "moex"


def test_refresh_one_provider_failing_keeps_others(price_providers: Providers) -> None:
    coin = _security("Bitcoin", "BTC", ccy="USD", asset_class="crypto", source="coingecko")
    us_share = _security("Boeing", "BA", ccy="USD", source="yahoo")
    ru_share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([coin, us_share, ru_share], USD="90")
    price_providers[PriceSource.YAHOO].go_down("Yahoo answered 429")
    price_providers[PriceSource.COINGECKO].quote("BTC", "60000", "USD", dt.date(2026, 1, 3))
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)

    response = _post(snapshot_id)

    assert response.status_code == 200, response.text
    rows = {r["position_id"]: r for r in response.json()["rows"]}
    assert rows[coin["id"]]["status"] == "updated"
    assert rows[ru_share["id"]]["status"] == "updated"
    assert rows[us_share["id"]]["status"] == "failed"
    assert rows[us_share["id"]]["message"] == "Yahoo answered 429"
    assert rows[us_share["id"]]["source"] == "yahoo"
    detail = _detail(snapshot_id)
    assert _row(detail, coin)["price"] == "60000.00000000"
    assert _row(detail, us_share)["price_origin"] == "carried"


def test_refresh_provider_crash_is_a_failed_row_not_a_500(price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    price_providers[PriceSource.MOEX].error = RuntimeError("boom")

    response = _post(snapshot_id)

    assert response.status_code == 200, response.text
    assert response.json()["rows"][0]["status"] == "failed"


def test_refresh_final_snapshot_409(price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    _finalize(snapshot_id)
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)

    assert _post(snapshot_id).status_code == 409
    assert not price_providers[PriceSource.MOEX].calls
    assert _row(_detail(snapshot_id), share)["price"] == "0.00000000"


def test_refresh_unknown_404() -> None:
    assert _post(999).status_code == 404


def test_refresh_on_a_reopened_week_skips_its_typed_prices(price_providers: Providers) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "55"}])
    _finalize(snapshot_id)
    client.post(f"/api/snapshots/{snapshot_id}/reopen", json={"reason": "check"})
    price_providers[PriceSource.MOEX].quote("GAZP", "101.5", "RUB", FRIDAY)

    rows = _post(snapshot_id).json()["rows"]

    assert [r["status"] for r in rows] == ["skipped_manual"]


# --- instrument validation: a non-manual source needs an external id --------------------------


def _new_instrument(**extra: object) -> dict:
    return {"asset_class": "share", "ticker": "AAA", "name": "Aaa", "ccy": "RUB"} | extra


def test_create_instrument_with_a_source_requires_an_external_id() -> None:
    for extra in ({"price_source": "moex"}, {"price_source": "yahoo", "external_id": "  "}):
        response = client.post("/api/instruments", json=_new_instrument(**extra))
        assert response.status_code == 422, response.text
    ok = client.post("/api/instruments", json=_new_instrument(price_source="manual"))
    assert ok.status_code == 201


def test_patch_source_without_an_id_is_422() -> None:
    created = client.post("/api/instruments", json=_new_instrument()).json()

    response = client.patch(f"/api/instruments/{created['id']}", json={"price_source": "moex"})

    assert response.status_code == 422
    assert client.get(f"/api/instruments/{created['id']}").json()["price_source"] == "manual"


def test_patch_clearing_the_id_of_a_sourced_instrument_is_422() -> None:
    created = client.post(
        "/api/instruments", json=_new_instrument(price_source="moex", external_id="AAA")
    ).json()

    response = client.patch(f"/api/instruments/{created['id']}", json={"external_id": None})

    assert response.status_code == 422
    assert client.get(f"/api/instruments/{created['id']}").json()["external_id"] == "AAA"


def test_patch_source_together_with_an_id_and_a_rename_still_work() -> None:
    created = client.post(
        "/api/instruments", json=_new_instrument(price_source="moex", external_id="AAA")
    ).json()
    url = f"/api/instruments/{created['id']}"

    assert client.patch(url, json={"name": "Renamed"}).status_code == 200
    assert (
        client.patch(url, json={"price_source": "manual", "external_id": None}).status_code == 200
    )
    both = client.patch(url, json={"price_source": "yahoo", "external_id": "AAA"})
    assert both.status_code == 200
