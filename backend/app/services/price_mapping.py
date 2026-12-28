"""One-off proposal of price sources for the active instruments (phase 5).

`propose_mappings` reads the instruments that have at least one active position and, with the
injected lookups (MOEX, CoinGecko's coin list), proposes a source and external id for each.
It writes nothing. `apply_mappings` writes the changes in one transaction.

Rules: crypto keeps its CoinGecko id if it is in the coin list (LUNA becomes `terra-luna-2`,
Terra 2.0); a bond whose ISIN is on MOEX goes to `moex` with its SECID and MOEX's face
value; RUB shares and funds found on MOEX by ticker go to `moex`; a USD share always goes to
`yahoo` with its ticker (never looked up on MOEX: tickers collide across exchanges); anything
else is left as it is, with a reason. The currency is never changed. A non-manual source always
has a non-empty external id.
"""

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from decimal import Decimal

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.instrument import Instrument
from app.models.position import Position
from app.providers.coingecko import list_coin_ids
from app.providers.moex import MoexSecurity, find_security, moex_client
from app.providers.prices import PriceProviderUnavailable
from app.schemas.enums import AssetClass, PriceSource
from app.schemas.instrument import PriceSourceSuggestion, PriceSourceSuggestionRequest
from app.services.bond_dates import drop_foreign_dates
from app.services.errors import UpstreamError

LUNA_COIN_ID = "terra-luna-2"


@dataclass(frozen=True)
class Lookups:
    """Network lookups, injected so tests use fakes."""

    coin_ids: Callable[[], set[str]]
    moex: Callable[[str], MoexSecurity | None]


@dataclass(frozen=True)
class Proposal:
    instrument_id: int
    ticker: str
    asset_class: AssetClass
    ccy: str
    current_source: PriceSource
    current_id: str | None
    proposed_source: PriceSource
    proposed_id: str | None
    current_face_value: Decimal | None
    proposed_face_value: Decimal | None
    reason: str

    @property
    def changed(self) -> bool:
        return (
            self.current_source != self.proposed_source
            or self.current_id != self.proposed_id
            or self.current_face_value != self.proposed_face_value
        )

    @property
    def manual(self) -> bool:
        return self.proposed_source == PriceSource.MANUAL


def _active_instruments(session: Session) -> list[Instrument]:
    active = select(Position.instrument_id).where(
        Position.is_active.is_(True), Position.instrument_id.is_not(None)
    )
    return list(
        session.scalars(
            select(Instrument).where(Instrument.id.in_(active)).order_by(Instrument.ticker)
        )
    )


def propose_mappings(session: Session, lookups: Lookups) -> list[Proposal]:
    """One proposal per active instrument, ordered by ticker. Writes nothing."""
    coins: set[str] | None = None
    proposals: list[Proposal] = []
    for item in _active_instruments(session):
        if item.asset_class == AssetClass.CRYPTO and coins is None:
            coins = lookups.coin_ids()
        proposals.append(_propose(item, lookups, coins or set()))
    return _drop_collisions(proposals)


@dataclass(frozen=True)
class _Decision:
    source: PriceSource
    external_id: str | None
    reason: str
    face_value: Decimal | None = None
    stay: bool = False
    """True when nothing was found: the caller keeps the instrument as it is."""


def _stay(reason: str) -> _Decision:
    return _Decision(PriceSource.MANUAL, None, reason, stay=True)


def _decide(
    *,
    asset_class: AssetClass,
    ticker: str,
    isin: str | None,
    ccy: str,
    external_id: str | None,
    current_source: PriceSource,
    lookups: Lookups,
    coins: set[str],
    bond_ticker_fallback: bool = False,
) -> _Decision:
    """The per-class rules shared by the mapping script and the suggestion endpoint.

    A decision with `stay=True` means nothing was found (the caller decides what that means:
    the script keeps the instrument, the suggestion says manual). `external_id` is the crypto
    id to verify.
    """
    ticker = ticker.strip()
    if asset_class == AssetClass.CRYPTO:
        coin = LUNA_COIN_ID if ticker.upper() == "LUNA" else (external_id or "").strip()
        if not coin:
            return _stay("no CoinGecko id stored")
        if coin not in coins:
            return _stay(f"CoinGecko id {coin} is not in /coins/list")
        reason = "Terra 2.0 (LUNA)" if coin == LUNA_COIN_ID else "CoinGecko id verified"
        return _Decision(PriceSource.COINGECKO, coin, reason)

    if asset_class == AssetClass.BOND:
        by_isin = lookups.moex(isin) if isin else None
        found = by_isin
        if found is None and bond_ticker_fallback and ticker:
            by_ticker = lookups.moex(ticker)
            # a SECID search spans every market: SBER the share is not a bond
            found = by_ticker if by_ticker is not None and by_ticker.market == "bonds" else None
        if not isin and not (bond_ticker_fallback and ticker):
            return _stay("bond without an ISIN")
        if found is None:
            tried = f"ISIN {isin}" if isin else ""
            if bond_ticker_fallback and ticker:
                tried = f"{tried} or ticker {ticker}" if tried else f"ticker {ticker}"
            return _stay(f"{tried} not found on MOEX as a bond")
        if found.facevalue is None:
            return _stay(f"MOEX has no face value for {found.secid}")
        reason = "ISIN found on MOEX" if found is by_isin else "ticker found on MOEX"
        return _Decision(PriceSource.MOEX, found.secid, reason, found.facevalue)

    if asset_class == AssetClass.SHARE and ccy == "USD":
        if not ticker:
            return _stay("no ticker")
        # US shares are priced from NYSE/NASDAQ; a MOEX ticker may be a different company
        return _Decision(PriceSource.YAHOO, ticker, "US share, priced from NYSE/NASDAQ")
    if asset_class == AssetClass.SHARE and ccy != "RUB":
        return _stay(f"no source for a {ccy} share")
    if asset_class in (AssetClass.SHARE, AssetClass.FUND):
        found = lookups.moex(ticker)
        if found is not None:
            return _Decision(PriceSource.MOEX, found.secid, "found on MOEX by ticker")
        return _stay("not found on MOEX")

    return _stay("no automatic source for this class")


def _propose(item: Instrument, lookups: Lookups, coins: set[str]) -> Proposal:
    def make(
        source: PriceSource, external_id: str | None, reason: str, face: Decimal | None = None
    ) -> Proposal:
        if source != PriceSource.MANUAL and not external_id:
            raise ValueError(f"{item.ticker}: a {source} source needs an external id")
        return Proposal(
            instrument_id=item.id,
            ticker=item.ticker,
            asset_class=item.asset_class,
            ccy=item.ccy,
            current_source=item.price_source,
            current_id=item.external_id,
            proposed_source=source,
            proposed_id=external_id,
            current_face_value=item.face_value,
            proposed_face_value=face if face is not None else item.face_value,
            reason=reason,
        )

    decision = _decide(
        asset_class=item.asset_class,
        ticker=item.ticker,
        isin=item.isin,
        ccy=item.ccy,
        external_id=item.external_id,
        current_source=item.price_source,
        lookups=lookups,
        coins=coins,
    )
    if decision.stay:
        # "stay": unchanged, except that a source without an id cannot stay as it is
        if item.price_source != PriceSource.MANUAL and not item.external_id:
            return make(PriceSource.MANUAL, None, f"{decision.reason}; no external id")
        return make(item.price_source, item.external_id, decision.reason)
    return make(decision.source, decision.external_id, decision.reason, decision.face_value)


def _drop_collisions(proposals: list[Proposal]) -> list[Proposal]:
    """(source, id) is unique: a proposal that would duplicate another instrument's stays put."""
    taken: set[tuple[PriceSource, str | None]] = set()
    result: list[Proposal] = []
    for proposal in proposals:
        key = (proposal.proposed_source, proposal.proposed_id)
        if proposal.manual or key not in taken:
            taken.add(key)
            result.append(proposal)
            continue
        result.append(
            replace(
                proposal,
                proposed_source=proposal.current_source,
                proposed_id=proposal.current_id,
                proposed_face_value=proposal.current_face_value,
                reason=f"{proposal.proposed_source}/{proposal.proposed_id} is already "
                "used by another instrument",
            )
        )
    return result


def apply_mappings(session: Session, proposals: list[Proposal]) -> int:
    """Write every changed proposal in one transaction; returns how many were written.

    Any failure rolls everything back.
    """
    try:
        count = 0
        for proposal in proposals:
            if not proposal.changed:
                continue
            if proposal.proposed_source != PriceSource.MANUAL and not proposal.proposed_id:
                raise ValueError(f"{proposal.ticker}: a non-manual source needs an external id")
            item = session.get(Instrument, proposal.instrument_id)
            if item is None:
                raise LookupError(f"instrument {proposal.instrument_id} not found")
            old_key = (item.price_source, item.external_id)
            item.price_source = proposal.proposed_source
            item.external_id = proposal.proposed_id
            drop_foreign_dates(item, *old_key)
            item.face_value = proposal.proposed_face_value
            session.flush()
            count += 1
        session.commit()
    except Exception:
        session.rollback()
        raise
    return count


def _label(source: PriceSource, external_id: str | None) -> str:
    return f"{source}/{external_id}" if external_id else str(source)


def render_report(proposals: list[Proposal]) -> str:
    """One line per instrument, then the list of those that stay manual."""
    lines = []
    for p in proposals:
        line = (
            f"{p.ticker} {p.asset_class} {p.ccy}: {_label(p.current_source, p.current_id)} → "
            f"{_label(p.proposed_source, p.proposed_id)} ({p.reason})"
        )
        if p.proposed_face_value != p.current_face_value:
            line += f" face value {p.current_face_value} → {p.proposed_face_value}"
        lines.append(line)
    manual = [p for p in proposals if p.manual]
    lines += ["", f"Stays manual ({len(manual)}):"]
    lines += [f"  {p.ticker} {p.ccy}: {p.reason}" for p in manual]
    return "\n".join(lines)


_COIN_TTL_S = 3600.0
_coin_cache: tuple[float, set[str]] | None = None
_coin_lock = threading.Lock()


def _cached_coin_ids() -> set[str]:
    """CoinGecko's coin list, kept in-process for an hour (it is large and rate limited). When a
    refresh fails and an older list exists, the older list is used."""
    global _coin_cache
    with _coin_lock:
        now = time.monotonic()
        if _coin_cache is None or now - _coin_cache[0] > _COIN_TTL_S:
            try:
                with httpx.Client() as client:
                    _coin_cache = (now, list_coin_ids(client))
            except PriceProviderUnavailable:
                if _coin_cache is None:
                    raise
        return _coin_cache[1]


def _moex_lookup(query: str) -> MoexSecurity | None:
    with moex_client() as client:
        return find_security(query, client)


def default_lookups() -> Lookups:
    """Lookups backed by the real MOEX and CoinGecko APIs."""
    return Lookups(coin_ids=_cached_coin_ids, moex=_moex_lookup)


def suggest_price_source(
    request: PriceSourceSuggestionRequest, lookups: Lookups
) -> PriceSourceSuggestion:
    """The mapping rules for one instrument; nothing is saved. A source that is down is an
    UpstreamError (502)."""
    try:
        coins = lookups.coin_ids() if request.asset_class == AssetClass.CRYPTO else set()
        decision = _decide(
            asset_class=request.asset_class,
            ticker=request.ticker,
            isin=(request.isin or "").strip() or None,
            ccy=request.ccy,
            external_id=request.external_id,
            current_source=PriceSource.MANUAL,
            lookups=lookups,
            coins=coins,
            bond_ticker_fallback=True,
        )
    except PriceProviderUnavailable as error:
        raise UpstreamError(str(error)) from error
    return PriceSourceSuggestion(
        price_source=decision.source,
        external_id=decision.external_id,
        face_value=decision.face_value,
        reason=decision.reason,
    )
