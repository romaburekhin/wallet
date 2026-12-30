"""Snapshot aggregates. Always computed from items on read, never stored."""

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

from app.schemas.enums import AssetClass
from app.services.valuation import quantize_money


class ItemLike(Protocol):
    asset_class: AssetClass
    ccy: str
    value_ccy: Decimal
    value_base: Decimal
    return_pct: int


@dataclass(frozen=True)
class Totals:
    assets_base: Decimal
    liabilities_base: Decimal  # negative or zero
    net_worth_base: Decimal


@dataclass(frozen=True)
class AssetClassTotal:
    asset_class: AssetClass
    value_base: Decimal


@dataclass(frozen=True)
class CurrencyTotal:
    ccy: str
    value_ccy: Decimal
    value_base: Decimal


def compute_totals(items: Iterable[ItemLike]) -> Totals:
    assets = Decimal(0)
    liabilities = Decimal(0)
    for item in items:
        if item.asset_class == AssetClass.LIABILITY:
            liabilities += item.value_base
        else:
            assets += item.value_base
    return Totals(
        assets_base=assets, liabilities_base=liabilities, net_worth_base=assets + liabilities
    )


def breakdown_by_asset_class(items: Iterable[ItemLike]) -> list[AssetClassTotal]:
    """One row per asset class present, in enum order."""
    sums: dict[AssetClass, Decimal] = defaultdict(Decimal)
    for item in items:
        sums[item.asset_class] += item.value_base
    return [AssetClassTotal(cls, sums[cls]) for cls in AssetClass if cls in sums]


def breakdown_by_currency(items: Iterable[ItemLike]) -> list[CurrencyTotal]:
    """One row per currency present, sorted by code. value_ccy counts each row's return share,
    like value_base does."""
    in_ccy: dict[str, Decimal] = defaultdict(Decimal)
    in_base: dict[str, Decimal] = defaultdict(Decimal)
    for item in items:
        in_ccy[item.ccy] += item.value_ccy * item.return_pct / 100
        in_base[item.ccy] += item.value_base
    return [CurrencyTotal(ccy, quantize_money(in_ccy[ccy]), in_base[ccy]) for ccy in sorted(in_ccy)]
