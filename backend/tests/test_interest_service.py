"""Interest entries: value rules, suggested rate, month sums and the year summary (made-up data)."""

import datetime as dt
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import FxRate, IncomeCategory
from app.schemas.enums import FxSource, SuggestedRateSource
from app.schemas.interest import IncomeCategoryCreate, InterestEntryWrite
from app.services import interest as svc
from app.services.errors import Conflict, NotFound, ValidationFailed

D = Decimal


def _category(session: Session, name: str) -> int:
    return session.scalars(select(IncomeCategory.id).where(IncomeCategory.name == name)).one()


def _add(
    session: Session,
    date: str,
    amount: str,
    *,
    category: str = "Coupons",
    ccy: str = "RUB",
    rate: str | None = None,
):
    return svc.create_entry(
        session,
        InterestEntryWrite(
            date=dt.date.fromisoformat(date),
            category_id=_category(session, category),
            amount=D(amount),
            ccy=ccy,
            rate=None if rate is None else D(rate),
        ),
    )


# --- value_base ---------------------------------------------------------------------------


def test_value_base_rounds_half_up() -> None:
    assert svc.value_base(D("10"), D("11.55555555")) == D("115.5556")  # rounded, not cut
    # A tie goes away from zero, for corrections too.
    assert svc.value_base(D("1"), D("0.00005")) == D("0.0001")
    assert svc.value_base(D("-1"), D("0.00005")) == D("-0.0001")
    assert svc.value_base(D("12.3456"), None) == D("12.3456")


def test_value_base_rounds_half_up_through_the_service(session: Session) -> None:
    entry = _add(session, "2025-04-01", "10", category="CNY deposit", ccy="CNY", rate="11.55555555")
    assert entry.value_base == D("115.5556")


# --- validation ---------------------------------------------------------------------------


def test_entry_validation(session: Session) -> None:
    coupons = _category(session, "Coupons")

    def body(**changes) -> InterestEntryWrite:
        fields = {
            "date": dt.date(2025, 4, 1),
            "category_id": coupons,
            "amount": D("10"),
            "ccy": "RUB",
            "rate": None,
        } | changes
        return InterestEntryWrite(**fields)

    with pytest.raises(ValidationFailed, match="rate"):
        svc.create_entry(session, body(ccy="CNY"))  # foreign without a rate: never 1
    with pytest.raises(ValidationFailed, match="rate"):
        svc.create_entry(session, body(rate=D("1")))  # a rate on the base currency
    with pytest.raises(ValidationFailed, match="category"):
        svc.create_entry(session, body(category_id=999_999))
    with pytest.raises(ValidationFailed, match="currency"):
        svc.create_entry(session, body(ccy="ZZZ", rate=D("2")))
    assert svc.list_entries(session, 2025, None) == []


def test_an_entry_too_large_to_represent_is_rejected(session: Session) -> None:
    with pytest.raises(ValidationFailed):
        _add(session, "2025-04-01", "9999999999999999.9999", ccy="CNY", rate="12")


def test_update_replaces_and_delete_removes(session: Session) -> None:
    created = _add(session, "2025-04-01", "10")
    updated = svc.update_entry(
        session,
        created.id,
        InterestEntryWrite(
            date=dt.date(2025, 5, 2),
            category_id=_category(session, "Dividends"),
            amount=D("20"),
            ccy="RUB",
            note="x",
        ),
    )
    assert (updated.date, updated.category_name, updated.value_base, updated.note) == (
        dt.date(2025, 5, 2),
        "Dividends",
        D("20.0000"),
        "x",
    )
    svc.delete_entry(session, created.id)
    assert svc.list_entries(session, 2025, None) == []
    with pytest.raises(NotFound):
        svc.delete_entry(session, created.id)
    with pytest.raises(NotFound):
        svc.update_entry(
            session,
            created.id,
            InterestEntryWrite(
                date=dt.date(2025, 5, 2),
                category_id=_category(session, "Dividends"),
                amount=D("1"),
                ccy="RUB",
            ),
        )


# --- categories ---------------------------------------------------------------------------


def test_category_duplicate_name_case_insensitive(session: Session) -> None:
    with pytest.raises(Conflict):
        svc.create_category(session, IncomeCategoryCreate(name=" coupons ", default_ccy="RUB"))
    created = svc.create_category(session, IncomeCategoryCreate(name=" Rent ", default_ccy="CNY"))
    assert (created.name, created.default_ccy, created.entry_count) == ("Rent", "CNY", 0)
    with pytest.raises(ValidationFailed):
        svc.create_category(session, IncomeCategoryCreate(name="Other", default_ccy="ZZZ"))


def test_categories_are_listed_by_name_with_entry_counts(session: Session) -> None:
    _add(session, "2025-04-01", "1")
    _add(session, "2025-04-02", "1")
    rows = svc.list_categories(session)
    names = [c.name for c in rows]
    assert names == sorted(names, key=str.lower)
    assert {c.name: c.entry_count for c in rows}["Coupons"] == 2
    assert {c.name: c.entry_count for c in rows}["Dividends"] == 0


# --- listing ------------------------------------------------------------------------------


def test_entries_list_by_year_and_month(session: Session) -> None:
    second = _add(session, "2025-04-10", "2")
    first = _add(session, "2025-04-02", "1")
    same_day = _add(session, "2025-04-10", "3")
    _add(session, "2025-05-01", "4")
    _add(session, "2024-04-10", "5")
    april = svc.list_entries(session, 2025, 4)
    assert [e.id for e in april] == [first.id, second.id, same_day.id]
    assert len(svc.list_entries(session, 2025, None)) == 4
    assert april[0].category_name == "Coupons"


# --- month sums ---------------------------------------------------------------------------


def test_month_sums_add_rounded_values(session: Session) -> None:
    _add(session, "2025-04-01", "100")
    _add(session, "2025-04-30", "10", category="CNY deposit", ccy="CNY", rate="11.5")
    # Two entries worth 0.00005 each round to 0.0001: the sum is 0.0002, not 0.0001.
    _add(session, "2025-06-01", "1", category="CNY deposit", ccy="CNY", rate="0.00005")
    _add(session, "2025-06-02", "1", category="CNY deposit", ccy="CNY", rate="0.00005")
    assert svc.month_interest(session, 2025) == {4: D("215.0000"), 6: D("0.0002")}
    assert svc.month_interest(session, 2024) == {}


def test_entries_summing_to_zero_give_zero(session: Session) -> None:
    _add(session, "2025-04-01", "50")
    _add(session, "2025-04-02", "-50")
    assert svc.month_interest(session, 2025) == {4: D("0.0000")}


# --- suggested rate -----------------------------------------------------------------------


def _fx(session: Session, date: str, ccy: str, rate: str) -> None:
    session.add(
        FxRate(
            date=dt.date.fromisoformat(date), ccy=ccy, rate_to_base=D(rate), source=FxSource.MANUAL
        )
    )
    session.commit()


def test_suggested_rate_ignores_newer_entries(session: Session) -> None:
    _add(session, "2025-03-10", "1", category="CNY deposit", ccy="CNY", rate="11.0")
    _add(session, "2025-10-10", "1", category="CNY deposit", ccy="CNY", rate="12.0")
    found = svc.suggested_rate(session, "CNY", dt.date(2025, 5, 1))
    assert found is not None
    assert (found.rate, found.source) == (D("11.0"), SuggestedRateSource.ENTRY)


def test_suggested_rate_on_the_same_day_takes_the_later_entry(session: Session) -> None:
    _add(session, "2025-03-10", "1", category="CNY deposit", ccy="CNY", rate="11.0")
    _add(session, "2025-03-10", "1", category="CNY deposit", ccy="CNY", rate="11.4")
    found = svc.suggested_rate(session, "CNY", dt.date(2025, 3, 10))
    assert found is not None and found.rate == D("11.4")


def test_suggested_rate_falls_back_to_fx_rates_then_later_entry(session: Session) -> None:
    _add(session, "2025-10-10", "1", category="CNY deposit", ccy="CNY", rate="12.0")
    _add(session, "2025-12-10", "1", category="CNY deposit", ccy="CNY", rate="13.0")
    _fx(session, "2025-01-01", "CNY", "11.2")
    _fx(session, "2025-09-01", "CNY", "11.9")
    found = svc.suggested_rate(session, "CNY", dt.date(2025, 5, 1))
    assert found is not None
    assert (found.rate, found.source) == (D("11.2"), SuggestedRateSource.FX_RATE)

    # Nothing on or before the date: the earliest later entry.
    later = svc.suggested_rate(session, "CNY", dt.date(2024, 5, 1))
    assert later is not None
    assert (later.rate, later.source) == (D("12.0"), SuggestedRateSource.ENTRY)

    assert svc.suggested_rate(session, "USD", dt.date(2025, 5, 1)) is None


def test_suggested_rate_for_the_base_currency_is_422(session: Session) -> None:
    with pytest.raises(ValidationFailed):
        svc.suggested_rate(session, "RUB", dt.date(2025, 5, 1))


# --- summary ------------------------------------------------------------------------------


def test_summary_by_category(session: Session) -> None:
    _add(session, "2025-03-05", "100")
    _add(session, "2025-03-20", "50", category="Dividends")
    _add(session, "2025-04-10", "10", category="CNY deposit", ccy="CNY", rate="11.5")
    _add(session, "2025-04-11", "300", category="Dividends")
    _add(session, "2024-04-11", "999")  # another year: not counted
    summary = svc.interest_summary(session, 2025)
    assert summary.year == 2025
    assert [(r.category_name, r.total) for r in summary.rows] == [
        ("Dividends", D("350.0000")),
        ("CNY deposit", D("115.0000")),
        ("Coupons", D("100.0000")),
    ]
    dividends = summary.rows[0]
    assert dividends.months == [None, None, D("50.0000"), D("300.0000")] + [None] * 8
    assert len(summary.month_totals) == 12
    assert summary.month_totals == [None, None, D("150.0000"), D("415.0000")] + [None] * 8
    assert summary.total == D("565.0000")


def test_summary_ties_sort_by_name_and_empty_year_has_no_rows(session: Session) -> None:
    _add(session, "2025-03-05", "10", category="Dividends")
    _add(session, "2025-03-06", "10")
    assert [r.category_name for r in svc.interest_summary(session, 2025).rows] == [
        "Coupons",
        "Dividends",
    ]
    empty = svc.interest_summary(session, 2031)
    assert empty.rows == [] and empty.month_totals == [None] * 12 and empty.total == D("0.0000")
