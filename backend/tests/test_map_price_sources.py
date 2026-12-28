"""Price-source mapping: proposals from fake lookups, dry run and one-transaction apply."""

import datetime as dt
from dataclasses import replace
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.instrument import Instrument
from app.models.position import Position
from app.providers.moex import MoexSecurity
from app.schemas.enums import AssetClass, PriceSource
from app.services.price_mapping import (
    Lookups,
    Proposal,
    apply_mappings,
    propose_mappings,
    render_report,
)

D = Decimal
COINS = {"bitcoin", "terra-luna-2", "made-up-coin"}


def moex_security(secid: str, facevalue: Decimal | None = None) -> MoexSecurity:
    return MoexSecurity(secid, None, "TQBR", "shares", "RUB", facevalue)


def lookups(known: dict[str, MoexSecurity] | None = None) -> Lookups:
    table = known or {}
    return Lookups(coin_ids=lambda: COINS, moex=lambda query: table.get(query))


def add(
    session: Session,
    ticker: str,
    asset_class: AssetClass,
    ccy: str = "RUB",
    *,
    isin: str | None = None,
    source: PriceSource = PriceSource.MANUAL,
    external_id: str | None = None,
    active: bool = True,
) -> Instrument:
    item = Instrument(
        asset_class=asset_class,
        ticker=ticker,
        name=f"{ticker} name",
        ccy=ccy,
        isin=isin,
        price_source=source,
        external_id=external_id,
    )
    session.add(item)
    session.flush()
    session.add(
        Position(
            name=f"{ticker} position",
            asset_class=asset_class,
            ccy=ccy,
            instrument_id=item.id,
            is_active=active,
        )
    )
    session.commit()
    return item


def by_ticker(proposals: list[Proposal]) -> dict[str, Proposal]:
    return {p.ticker: p for p in proposals}


@pytest.mark.parametrize(
    ("old_source", "old_id", "manual", "expected"),
    [
        (PriceSource.MOEX, "OLD", False, None),
        (PriceSource.MOEX, "OLD", True, dt.date(2030, 1, 1)),
        (PriceSource.MANUAL, None, False, dt.date(2030, 1, 1)),
    ],
    ids=["repointed", "typed-dates", "returning-from-manual"],
)
def test_apply_drops_fetched_dates_of_the_previous_security(
    session: Session,
    old_source: PriceSource,
    old_id: str | None,
    manual: bool,
    expected: dt.date | None,
) -> None:
    bond = add(
        session,
        "BONDX",
        AssetClass.BOND,
        isin="RU0000000001",
        source=old_source,
        external_id=old_id,
    )
    bond.maturity_date = dt.date(2030, 1, 1)
    bond.dates_manual = manual
    session.commit()
    found = {"RU0000000001": moex_security("NEW", D("1000"))}

    apply_mappings(session, propose_mappings(session, lookups(found)))

    session.refresh(bond)
    assert (bond.external_id, bond.maturity_date) == ("NEW", expected)


def test_proposals_per_class(session: Session) -> None:
    add(session, "BTC", AssetClass.CRYPTO, "USD", external_id="bitcoin")
    add(session, "ODDCOIN", AssetClass.CRYPTO, "USD", external_id="no-such-coin")
    add(session, "BONDX", AssetClass.BOND, isin="RU0000000001")
    add(session, "SHAREA", AssetClass.SHARE)
    add(session, "FUNDA", AssetClass.FUND)
    add(session, "USCO", AssetClass.SHARE, "USD")
    add(session, "EUSHARE", AssetClass.SHARE, "EUR")
    known = {
        "RU0000000001": moex_security("RU0000000001", D("1000")),
        "SHAREA": moex_security("SHAREA"),
        "FUNDA": moex_security("FUNDA2"),
    }
    result = by_ticker(propose_mappings(session, lookups(known)))

    assert (result["BTC"].proposed_source, result["BTC"].proposed_id) == (
        PriceSource.COINGECKO,
        "bitcoin",
    )
    assert result["ODDCOIN"].proposed_source == PriceSource.MANUAL
    assert "not in /coins/list" in result["ODDCOIN"].reason
    bond = result["BONDX"]
    assert (bond.proposed_source, bond.proposed_id) == (PriceSource.MOEX, "RU0000000001")
    assert bond.proposed_face_value == D("1000")
    assert result["SHAREA"].proposed_id == "SHAREA"
    assert (result["FUNDA"].proposed_source, result["FUNDA"].proposed_id) == (
        PriceSource.MOEX,
        "FUNDA2",
    )
    assert (result["USCO"].proposed_source, result["USCO"].proposed_id) == (
        PriceSource.YAHOO,
        "USCO",
    )
    assert result["EUSHARE"].proposed_source == PriceSource.MANUAL
    for proposal in result.values():
        assert proposal.manual or proposal.proposed_id


def test_usd_share_is_yahoo_even_if_ticker_exists_on_moex(session: Session) -> None:
    add(session, "TT", AssetClass.SHARE, "USD")
    seen: list[str] = []

    def moex(query: str) -> MoexSecurity | None:
        seen.append(query)
        return moex_security("TT")

    [proposal] = propose_mappings(session, Lookups(coin_ids=lambda: COINS, moex=moex))
    assert (proposal.proposed_source, proposal.proposed_id) == (PriceSource.YAHOO, "TT")
    assert seen == []  # never looked up on MOEX


def test_luna_mapped_to_terra_luna(session: Session) -> None:
    add(session, "LUNA", AssetClass.CRYPTO, "USD", source=PriceSource.COINGECKO, external_id="x")
    [proposal] = propose_mappings(session, lookups())
    assert proposal.proposed_source == PriceSource.COINGECKO
    assert proposal.proposed_id == "terra-luna-2"
    assert "Terra 2.0 (LUNA)" in proposal.reason


def test_unknown_stays_manual(session: Session) -> None:
    add(session, "NOPE", AssetClass.SHARE)
    add(session, "NOISIN", AssetClass.BOND)
    add(session, "OLDFUND", AssetClass.FUND, active=False)
    proposals = by_ticker(propose_mappings(session, lookups()))
    assert set(proposals) == {"NOPE", "NOISIN"}  # inactive-only instruments are skipped
    assert all(p.manual and not p.changed for p in proposals.values())
    report = render_report(list(proposals.values()))
    assert "Stays manual (2):" in report
    assert "NOPE share RUB: manual → manual (not found on MOEX)" in report


def snapshot_of(session: Session) -> list[tuple[str, PriceSource, str | None, Decimal | None]]:
    session.expire_all()
    rows = session.scalars(select(Instrument).order_by(Instrument.ticker))
    return [(i.ticker, i.price_source, i.external_id, i.face_value) for i in rows]


def test_dry_run_writes_nothing(session: Session) -> None:
    add(session, "SHAREA", AssetClass.SHARE)
    add(session, "BTC", AssetClass.CRYPTO, "USD", external_id="bitcoin")
    before = snapshot_of(session)
    proposals = propose_mappings(session, lookups({"SHAREA": moex_security("SHAREA")}))
    assert any(p.changed for p in proposals)
    session.rollback()
    assert snapshot_of(session) == before


def test_apply_writes_changes(session: Session) -> None:
    add(session, "SHAREA", AssetClass.SHARE)
    add(session, "BONDX", AssetClass.BOND, isin="RU0000000001")
    known = {
        "SHAREA": moex_security("SHAREA"),
        "RU0000000001": moex_security("RU0000000001", D("1000")),
    }
    proposals = propose_mappings(session, lookups(known))
    assert apply_mappings(session, proposals) == 2
    rows = {t: (s, e, f) for t, s, e, f in snapshot_of(session)}
    assert rows["SHAREA"] == (PriceSource.MOEX, "SHAREA", None)
    assert rows["BONDX"] == (PriceSource.MOEX, "RU0000000001", D("1000"))


def test_apply_is_one_transaction(session: Session) -> None:
    add(session, "AAA", AssetClass.SHARE)
    add(session, "ZZZ", AssetClass.SHARE)
    before = snapshot_of(session)
    proposals = propose_mappings(
        session, lookups({"AAA": moex_security("AAA"), "ZZZ": moex_security("ZZZ")})
    )
    broken = replace(proposals[1], instrument_id=999_999)
    with pytest.raises(LookupError):
        apply_mappings(session, [proposals[0], broken])
    assert snapshot_of(session) == before


def test_apply_rejects_non_manual_without_external_id(session: Session) -> None:
    add(session, "AAA", AssetClass.SHARE)
    [proposal] = propose_mappings(session, lookups({"AAA": moex_security("AAA")}))
    with pytest.raises(ValueError, match="external id"):
        apply_mappings(session, [replace(proposal, proposed_id="")])
    assert snapshot_of(session)[0][1] == PriceSource.MANUAL
