import datetime as dt
from dataclasses import dataclass
from decimal import Decimal

import pytest

from app.schemas.enums import AssetClass
from app.services.fx import MissingFxRate, require_rate
from app.services.snapshots import (
    breakdown_by_asset_class,
    breakdown_by_currency,
    compute_totals,
)
from app.services.valuation import value_base_of, value_ccy_of

D = Decimal


@dataclass
class Item:
    asset_class: AssetClass
    ccy: str
    value_ccy: Decimal
    value_base: Decimal
    return_pct: int = 100


ITEMS = [
    Item(AssetClass.BANK_CASH, "RUB", D("100.00"), D("100.00")),
    Item(AssetClass.BANK_CASH, "USD", D("10"), D("800.00")),
    Item(AssetClass.SHARE, "USD", D("5"), D("400.00")),
    Item(AssetClass.LIABILITY, "RUB", D("-300"), D("-300.00")),
    Item(AssetClass.LIABILITY, "USD", D("-1"), D("-80.00")),
]


def test_totals_split_assets_and_liabilities() -> None:
    totals = compute_totals(ITEMS)
    assert totals.assets_base == D("1300.00")
    assert totals.liabilities_base == D("-380.00")
    assert totals.net_worth_base == D("920.00")


def test_totals_of_empty_snapshot_are_zero() -> None:
    totals = compute_totals([])
    assert totals.assets_base == totals.liabilities_base == totals.net_worth_base == 0


def test_breakdown_by_asset_class_in_enum_order() -> None:
    result = breakdown_by_asset_class(ITEMS)
    assert [(r.asset_class, r.value_base) for r in result] == [
        (AssetClass.BANK_CASH, D("900.00")),
        (AssetClass.LIABILITY, D("-380.00")),
        (AssetClass.SHARE, D("400.00")),
    ]


def test_breakdown_by_currency_sorted_with_both_values() -> None:
    result = breakdown_by_currency(ITEMS)
    assert [(r.ccy, r.value_ccy, r.value_base) for r in result] == [
        ("RUB", D("-200"), D("-200.00")),
        ("USD", D("14"), D("1120.00")),
    ]


def test_breakdowns_sum_to_net_worth() -> None:
    net = compute_totals(ITEMS).net_worth_base
    assert sum(r.value_base for r in breakdown_by_asset_class(ITEMS)) == net
    assert sum(r.value_base for r in breakdown_by_currency(ITEMS)) == net


def test_missing_fx_rate_is_an_error_never_one() -> None:
    with pytest.raises(MissingFxRate) as exc:
        require_rate({"EUR": D("90")}, "USD", dt.date(2026, 11, 14))
    assert exc.value.ccy == "USD"
    assert "USD" in str(exc.value) and "2026-11-14" in str(exc.value)


def test_base_currency_rate_is_one_by_definition() -> None:
    assert require_rate({}, "RUB", dt.date(2026, 11, 14)) == 1


def test_rate_lookup() -> None:
    assert require_rate({"USD": D("82.83")}, "USD", dt.date(2026, 11, 14)) == D("82.83")


def test_value_ccy_of_security_and_balance() -> None:
    assert value_ccy_of(qty=D("0.04018"), price=D("67356")) == D("2706.3641")
    assert value_ccy_of(balance=D("2338")) == D("2338.0000")


def test_value_ccy_of_zero_qty_without_price() -> None:
    assert value_ccy_of(qty=D("0"), price=None) == 0


def test_value_ccy_of_requires_price_for_nonzero_qty() -> None:
    with pytest.raises(ValueError):
        value_ccy_of(qty=D("1"), price=None)


def test_value_base_rounds_half_up_to_kopecks() -> None:
    assert value_base_of(D("1.005"), D("1"), 100) == D("1.01")
    assert value_base_of(D("35873"), D("82.83"), 100) == D("2971360.59")


def test_value_base_rejects_non_positive_rate() -> None:
    with pytest.raises(ValueError):
        value_base_of(D("1"), D("0"), 100)
