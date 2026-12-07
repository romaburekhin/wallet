from collections.abc import Mapping
from typing import Annotated

from fastapi import Depends

from app.providers.cbr import CbrProvider, FxRateProvider
from app.providers.coingecko import CoinGeckoProvider
from app.providers.moex import MoexProvider
from app.providers.prices import PriceProvider
from app.providers.yahoo import YahooProvider
from app.schemas.enums import PriceSource
from app.services import price_mapping


def get_fx_provider() -> FxRateProvider:
    """The FX rate source. Tests override this dependency with a fake (no network)."""
    return CbrProvider()


FxProviderDep = Annotated[FxRateProvider, Depends(get_fx_provider)]


def get_price_providers() -> Mapping[PriceSource, PriceProvider]:
    """The price sources by PriceSource. Tests override this dependency with fakes (no network)."""
    return {
        PriceSource.MOEX: MoexProvider(),
        PriceSource.COINGECKO: CoinGeckoProvider(),
        PriceSource.YAHOO: YahooProvider(),
    }


PriceProvidersDep = Annotated[Mapping[PriceSource, PriceProvider], Depends(get_price_providers)]


def get_price_lookups() -> price_mapping.Lookups:
    """Network lookups for price-source suggestions (MOEX search, CoinGecko coin list). Tests
    override this dependency with fakes."""
    return price_mapping.default_lookups()


PriceLookupsDep = Annotated[price_mapping.Lookups, Depends(get_price_lookups)]
