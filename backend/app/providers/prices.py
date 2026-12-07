"""Price providers for securities and crypto (phase 5).

One interface, three independent implementations: MOEX ISS (Russian shares, funds, bonds),
CoinGecko (crypto), Yahoo Finance (US shares). Only tickers, ISINs, coin ids and dates are sent
out. Providers never raise for a problem with one instrument: they return a PriceError for it.
"""

import datetime as dt
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

from app.schemas.enums import AssetClass, PriceSource

WINDOW_DAYS = 14
"""How far back a provider looks for the last quote on or before the requested date."""


@dataclass(frozen=True)
class PriceRequest:
    instrument_id: int
    external_id: str
    """MOEX SECID, CoinGecko coin id or Yahoo ticker."""
    ccy: str
    """The instrument's currency; MOEX picks the board trading in it when there is one."""
    asset_class: AssetClass


@dataclass(frozen=True)
class Quote:
    price: Decimal
    """Price per unit in `ccy`. Bonds: per bond (MOEX % of face x FACEVALUE / 100), not %.
    May carry more than 8 decimal places; the service rounds half-up to 8 (the price scale) and
    rejects a price that rounds to zero."""
    ccy: str
    price_date: dt.date
    """The trading day (or coin day) the price belongs to, on or before the requested date."""
    source: PriceSource
    face_value: Decimal | None = None
    """Bonds: MOEX's current face value per bond (shrinks for amortizing bonds)."""
    at_face_value: bool = False
    """True when a MOEX bond had no trade in the window and `price` is its face value."""


@dataclass(frozen=True)
class PriceError:
    message: str


class PriceProviderUnavailable(Exception):
    """The whole source is down (timeouts, 5xx after a retry, rate limit)."""


class PriceProvider(Protocol):
    source: PriceSource

    def fetch(
        self, requests: Sequence[PriceRequest], date: dt.date
    ) -> dict[int, Quote | PriceError]:
        """One entry per request, keyed by instrument_id. Raises PriceProviderUnavailable only
        when the whole source is down."""
        ...
