"""Phase 5.2: bank rename and price-source suggestion. Made-up data, fake lookups, no network."""

from collections.abc import Iterator
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import get_price_lookups
from app.main import app
from app.providers.moex import MoexSecurity
from app.providers.prices import PriceProviderUnavailable
from app.services import price_mapping
from app.services.price_mapping import Lookups

client = TestClient(app)
D = Decimal


def _position(name: str, institution: str | None, ccy: str = "RUB") -> dict:
    response = client.post(
        "/api/positions",
        json={"name": name, "asset_class": "bank_cash", "ccy": ccy, "institution": institution},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _institutions() -> list[tuple[str, str | None]]:
    rows = client.get("/api/positions", params={"include_archived": True}).json()
    return sorted((row["name"], row["institution"]) for row in rows)


def _rename(from_name: str, to_name: str):
    return client.post(
        "/api/institutions/rename", json={"from_name": from_name, "to_name": to_name}
    )


def test_rename_updates_all_positions_including_archived() -> None:
    first = _position("Cash", "Old Bank")
    _position("Savings", "Old Bank", "USD")
    _position("Other", "Third Bank")
    client.patch(f"/api/positions/{first['id']}", json={"is_active": False})
    response = _rename("  Old Bank ", " New Bank ")
    assert response.status_code == 200
    assert response.json() == {"updated": 2}
    assert _institutions() == [
        ("Cash", "New Bank"),
        ("Other", "Third Bank"),
        ("Savings", "New Bank"),
    ]


def test_rename_merges_onto_an_existing_bank() -> None:
    _position("Cash", "Bank A")
    _position("Deposit", "Bank B")
    assert _rename("Bank A", "Bank B").json() == {"updated": 1}
    assert _institutions() == [("Cash", "Bank B"), ("Deposit", "Bank B")]


def test_rename_collision_is_409_and_writes_nothing() -> None:
    _position("Cash", "Bank A")
    _position("Deposit", "Bank A")
    _position("Deposit", "Bank B")
    response = _rename("Bank A", "Bank B")
    assert response.status_code == 409
    assert "Deposit" in response.json()["detail"]
    assert _institutions() == [("Cash", "Bank A"), ("Deposit", "Bank A"), ("Deposit", "Bank B")]


def test_rename_collision_needs_the_same_currency() -> None:
    _position("Cash", "Bank A", "USD")
    _position("Cash", "Bank B", "RUB")
    assert _rename("Bank A", "Bank B").json() == {"updated": 1}


def test_rename_collision_with_an_archived_position_is_409() -> None:
    _position("Cash", "Bank A")
    archived = _position("Cash", "Bank B")
    client.patch(f"/api/positions/{archived['id']}", json={"is_active": False})
    assert _rename("Bank A", "Bank B").status_code == 409
    assert _institutions() == [("Cash", "Bank A"), ("Cash", "Bank B")]


def test_rename_matches_a_stored_name_with_stray_spaces(session: Session) -> None:
    created = _position("Cash", "Bank A")
    session.execute(
        text("UPDATE positions SET institution = 'Bank A ' WHERE id = :id"), {"id": created["id"]}
    )
    session.commit()
    assert _rename("Bank A", "Bank B").json() == {"updated": 1}
    assert _institutions() == [("Cash", "Bank B")]


def test_rename_unknown_bank_is_404() -> None:
    _position("Cash", "Bank A")
    assert _rename("Nowhere", "Bank B").status_code == 404


def test_rename_to_the_same_name_updates_nothing() -> None:
    _position("Cash", "Bank A")
    assert _rename("Bank A", " Bank A ").json() == {"updated": 0}


# --- price-source suggestion ---------------------------------------------------------------

COINS = {"bitcoin", "terra-luna-2"}
KNOWN = {
    "RU0000000001": MoexSecurity("SU00001RMFS1", "RU0000000001", "TQOB", "bonds", "RUB", D("1000")),
    "SBERX": MoexSecurity("SBERX", None, "TQBR", "shares", "RUB", None),
    "BNDT": MoexSecurity("RU000BNDT001", None, "TQCB", "bonds", "RUB", D("500")),
    "FUNDX": MoexSecurity("FUNDX", None, "TQTF", "shares", "RUB", None),
    "SHRX": MoexSecurity("SHRX", None, "TQBR", "shares", "RUB", None),
}


def _override(lookups: Lookups) -> Iterator[None]:
    app.dependency_overrides[get_price_lookups] = lambda: lookups
    yield
    app.dependency_overrides.pop(get_price_lookups, None)


@pytest.fixture
def lookups() -> Iterator[None]:
    yield from _override(Lookups(coin_ids=lambda: COINS, moex=KNOWN.get))


def _suggest(**fields: object):
    body = {"asset_class": "share", "ticker": "NOPE", "ccy": "RUB"} | fields
    return client.post("/api/instruments/price-source-suggestion", json=body)


CASES = [
    (
        {"asset_class": "crypto", "ticker": "BTC", "ccy": "USD", "external_id": "bitcoin"},
        "coingecko",
        "bitcoin",
        None,
    ),
    ({"asset_class": "crypto", "ticker": "LUNA", "ccy": "USD"}, "coingecko", "terra-luna-2", None),
    (
        {"asset_class": "crypto", "ticker": "XYZ", "ccy": "USD", "external_id": "nope"},
        "manual",
        None,
        None,
    ),
    (
        {"asset_class": "bond", "ticker": "Bond", "isin": "RU0000000001", "ccy": "RUB"},
        "moex",
        "SU00001RMFS1",
        "1000",
    ),
    ({"asset_class": "bond", "ticker": "BNDT", "ccy": "RUB"}, "moex", "RU000BNDT001", "500"),
    ({"asset_class": "bond", "ticker": "SBERX", "ccy": "RUB"}, "manual", None, None),
    ({"asset_class": "share", "ticker": "  ", "ccy": "USD"}, "manual", None, None),
    ({"asset_class": "bond", "ticker": "Zzz", "isin": "RU9", "ccy": "RUB"}, "manual", None, None),
    ({"asset_class": "share", "ticker": "SHRX", "ccy": "RUB"}, "moex", "SHRX", None),
    ({"asset_class": "fund", "ticker": "FUNDX", "ccy": "RUB"}, "moex", "FUNDX", None),
    ({"asset_class": "share", "ticker": "SHRX", "ccy": "USD"}, "yahoo", "SHRX", None),
    ({"asset_class": "share", "ticker": "SHRX", "ccy": "EUR"}, "manual", None, None),
    ({"asset_class": "share", "ticker": "NOPE", "ccy": "RUB"}, "manual", None, None),
    ({"asset_class": "fund", "ticker": "NOPE", "ccy": "RUB"}, "manual", None, None),
]


@pytest.mark.usefixtures("lookups")
@pytest.mark.parametrize(("fields", "source", "external_id", "face"), CASES)
def test_suggestions_per_class(
    fields: dict, source: str, external_id: str | None, face: str | None
) -> None:
    response = _suggest(**fields)
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["price_source"], body["external_id"], body["face_value"]) == (
        source,
        external_id,
        face,
    )
    assert body["reason"]


def test_suggestion_lookup_down_is_502() -> None:
    def down(_query: str) -> MoexSecurity | None:
        raise PriceProviderUnavailable("MOEX is down")

    def no_coins() -> set[str]:
        raise PriceProviderUnavailable("CoinGecko is down")

    for _ in _override(Lookups(coin_ids=no_coins, moex=down)):
        assert _suggest(ticker="SHRX").status_code == 502
        assert _suggest(asset_class="crypto", ticker="BTC", ccy="USD").status_code == 502
        # a USD share never touches MOEX, so a MOEX outage does not matter
        assert _suggest(ticker="SHRX", ccy="USD").status_code == 200


def test_bond_miss_reason_mentions_isin_and_ticker() -> None:
    for _ in _override(Lookups(coin_ids=lambda: COINS, moex=KNOWN.get)):
        reason = _suggest(asset_class="bond", ticker="Zzz", isin="RU9").json()["reason"]
        assert "RU9" in reason and "Zzz" in reason


def test_coin_list_cache_ttl_and_stale_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [1000.0]
    answers: list[set[str] | Exception] = [{"a"}, {"b"}, PriceProviderUnavailable("down")]
    calls: list[int] = []

    def fake_list(_client: object) -> set[str]:
        calls.append(1)
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(price_mapping, "_coin_cache", None)
    monkeypatch.setattr(price_mapping, "list_coin_ids", fake_list)
    monkeypatch.setattr(price_mapping.time, "monotonic", lambda: clock[0])
    assert price_mapping._cached_coin_ids() == {"a"}
    clock[0] += 100
    assert price_mapping._cached_coin_ids() == {"a"} and len(calls) == 1
    clock[0] += 4000
    assert price_mapping._cached_coin_ids() == {"b"} and len(calls) == 2
    clock[0] += 4000  # refresh fails: the stale list is used
    assert price_mapping._cached_coin_ids() == {"b"} and len(calls) == 3


def test_coin_list_failure_without_a_stale_list_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(_client: object) -> set[str]:
        raise PriceProviderUnavailable("down")

    monkeypatch.setattr(price_mapping, "_coin_cache", None)
    monkeypatch.setattr(price_mapping, "list_coin_ids", fail)
    with pytest.raises(PriceProviderUnavailable):
        price_mapping._cached_coin_ids()
