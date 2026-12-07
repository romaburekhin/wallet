"""Importer tests on a tiny synthetic workbook (no real data)."""

import datetime as dt
from decimal import Decimal
from pathlib import Path

import openpyxl
import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.importers.excel import (
    DatabaseNotEmpty,
    ImportFailed,
    ResetRefused,
    import_workbook,
    parse_workbook,
    render_report,
)
from app.models import FxRate, Instrument, Position, Snapshot, SnapshotItem
from app.schemas.enums import AssetClass, FxSource, SnapshotSource, SnapshotStatus
from app.services.fx import MissingFxRate

D = Decimal
CURRENCIES = {"RUB", "USD", "EUR", "CNY", "GBP", "CHF", "CAD", "RSD"}
DATES = [dt.datetime(2026, 1, 3), dt.datetime(2026, 1, 10)]
LABELS = ["shares", "bond", "funds", "AR", "Bank cash", "Cash", "Crypto", "Deposit", "Total"]


def build_workbook(path: Path, *, rates: dict[str, float] | None = None) -> Path:
    wb = openpyxl.Workbook()
    model = wb.active
    model.title = "model"
    rates = {"RUB": 1.0, "USD": 80.0, "EUR": 90.0} if rates is None else rates
    model["O1"], model["P1"] = "CCY", "ex_rate"
    for i, (code, rate) in enumerate(rates.items(), start=2):
        model.cell(i, 15).value = code
        model.cell(i, 16).value = rate
    for i, date in enumerate(DATES, start=2):
        model.cell(62, i).value = date
    legacy = {
        # label: (first date, second date); None = empty cell
        "shares": (100.5, 110),
        "bond": (200, 210),
        "funds": (None, 50),
        "AR": (30, 35),
        "Bank cash": (400, 410),
        "Cash": (10, 11),
        "Crypto": (5, 6),
        "Deposit": (None, 70),
    }
    for row, label in enumerate(LABELS, start=63):
        model.cell(row, 1).value = label
        if label == "Total":
            for col in (2, 3):
                model.cell(row, col).value = sum(v[col - 2] or 0 for v in legacy.values())
        else:
            for col, value in enumerate(legacy[label], start=2):
                model.cell(row, col).value = value

    assets = wb.create_sheet("st_assets")
    assets.append([None, "account", "ccy", "brocker", "balance", "user", "asset_type"])
    assets.append([1, "Main", "RUB", "BankA", 1000, None, "Bank cash"])
    assets.append([2, "Main", "RUB", "BankA", 500, None, "Bank cash"])  # duplicate key
    assets.append([3, "Wallet EUR", "USD", "other", 10, None, "Cash"])  # name/ccy mismatch
    assets.append([4, "AR", "EUR", "other", 20, "Friend", "AR"])
    assets.append([5, "AR", "RUB", "other", -300, "Me", "AR", "Credit card"])
    assets.append([6, "Mystery", "RUB", "other", 5, None, "Weird type"])
    assets.append([7, "Term", "RUB", "BankA", 2000, None, "Deposit"])
    assets.append([8, "Term", "USD", "BankA", 100, None, "Deposit"])
    assets.append([9, "Debit", "USD", "other", -5, None, "Bank cash"])  # negative, stays bank_cash
    assets.append([10, "AR", "RUB", "other", 0, "Bank", "AR", "Credit card"])  # zero credit card

    header = [None, "ticket", "ccy", "Qnt", "brocker", "price", "Val"]
    shares = wb.create_sheet("shares")
    shares.append(header)
    shares.append([1, "ACME", "USD", 3, "Broker", 7.5, 22.5])
    shares.append([2, "RUSS", "RUB", 10, "Broker", 2, 20])
    bonds = wb.create_sheet("bonds")
    bonds.append([None, "ticket", "ISIN", "ccy", "Qnt", "brocker", "asset_type", "price", "Val"])
    bonds.append([1, "BND", None, "EUR", 2, "Broker", "bond", 100, 200])
    funds = wb.create_sheet("funds")
    funds.append([None, "ticket", "price", "ccy", "Qnt", "brocker", "val"])
    funds.append([1, "FND", 2.5, "RUB", 4, "Broker", 10])
    funds.append([None, "stray", 47.3, 5518.0, 99])  # garbage row
    crypto = wb.create_sheet("crypto")
    crypto.append([None, "ticket", "Qnt", "brocker", "ccy", "asset_type", "price", "val"])
    crypto.append([1, "bitcoin", 0.5, "Binance", "USD", "crypto", 1000, 500])
    crypto.append([2, "bnb", 0, "Binance", "USD", "crypto", None, 0])
    wb.save(path)
    return path


@pytest.fixture
def xlsx(tmp_path: Path) -> Path:
    return build_workbook(tmp_path / "wallet.xlsx")


def _class_totals(session: Session, date: dt.date) -> dict[AssetClass, Decimal]:
    rows = session.execute(
        select(SnapshotItem.asset_class, func.sum(SnapshotItem.value_base))
        .join(Snapshot)
        .where(Snapshot.date == date)
        .group_by(SnapshotItem.asset_class)
    )
    return dict(rows.all())


def test_legacy_snapshots(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    first = session.scalar(select(Snapshot).where(Snapshot.date == dt.date(2026, 1, 3)))
    assert first.source == SnapshotSource.LEGACY_IMPORT
    assert first.status == SnapshotStatus.FINAL
    assert first.finalized_at is not None
    items = {item.asset_class: item for item in first.items}
    # Empty cells (funds, deposit) produce no item.
    assert set(items) == {
        AssetClass.SHARE,
        AssetClass.BOND,
        AssetClass.RECEIVABLE,
        AssetClass.BANK_CASH,
        AssetClass.CASH,
        AssetClass.CRYPTO,
    }
    share = items[AssetClass.SHARE]
    assert share.position_id is None and share.qty is None and share.price is None
    assert (share.ccy, share.fx_rate, share.value_ccy, share.value_base) == (
        "RUB",
        D(1),
        D("100.5"),
        D("100.5"),
    )


def test_last_date_is_position_level_and_replaces_legacy_column(
    session: Session, xlsx: Path
) -> None:
    result = import_workbook(session, xlsx)
    assert result.snapshot_date == dt.date(2026, 1, 10)
    assert session.scalar(select(func.count()).select_from(Snapshot)) == 2  # one per date
    full = session.scalar(select(Snapshot).where(Snapshot.date == dt.date(2026, 1, 10)))
    assert all(item.position_id is not None for item in full.items)
    assert full.source == SnapshotSource.LEGACY_IMPORT and full.status == SnapshotStatus.FINAL


def test_position_level_values_and_classes(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    totals = _class_totals(session, dt.date(2026, 1, 10))
    assert totals[AssetClass.SHARE] == D("22.5") * 80 + 20  # ACME in USD + RUSS in RUB
    assert totals[AssetClass.BOND] == D("200") * 90
    assert totals[AssetClass.FUND] == D("10")
    assert totals[AssetClass.CRYPTO] == D("500") * 80  # bnb is 0
    assert totals[AssetClass.DEPOSIT] == D("2000") + D("100") * 80
    assert totals[AssetClass.CASH] == D("10") * 80
    assert totals[AssetClass.RECEIVABLE] == D("20") * 90
    assert totals[AssetClass.LIABILITY] == D("-300")
    # Negative bank cash stays in its class (class follows the account's nature, not its sign).
    assert totals[AssetClass.BANK_CASH] == D("1500") - D("5") * 80


def test_ar_liabilities_and_counterparties(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    liabilities = {
        p.name: p
        for p in session.scalars(
            select(Position).where(Position.asset_class == AssetClass.LIABILITY)
        )
    }
    assert set(liabilities) == {"AR - Me", "AR - Bank"}  # negative AR + credit card at zero
    assert liabilities["AR - Me"].comment == "Credit card"
    # Counterparty is set for every AR row, receivable or liability.
    assert liabilities["AR - Me"].counterparty == "Me"
    assert liabilities["AR - Bank"].counterparty == "Bank"
    receivable = session.scalar(
        select(Position).where(Position.asset_class == AssetClass.RECEIVABLE)
    )
    assert receivable.counterparty == "Friend"
    debit = session.scalar(select(Position).where(Position.name == "Debit"))
    assert debit.asset_class == AssetClass.BANK_CASH and debit.counterparty is None


def test_duplicate_names_are_made_unique_and_flagged(session: Session, xlsx: Path) -> None:
    result = import_workbook(session, xlsx)
    names = set(session.scalars(select(Position.name).where(Position.name.like("Main%"))))
    assert names == {"Main", "Main #2"}
    assert "duplicate_position" in {a.category for a in result.anomalies}


def test_anomalies_reported_not_fixed(session: Session, xlsx: Path) -> None:
    result = import_workbook(session, xlsx)
    by_category = {a.category: a for a in result.anomalies}
    assert "'Wallet EUR'" in by_category["ccy_name_mismatch"].message
    assert "Weird type" in by_category["unmapped_asset_type"].message
    assert "stray" in by_category["skipped_row"].message
    assert by_category["zero_quantity"].where == "crypto!3"
    # The mismatching row is imported as-is, with its stated currency.
    wallet = session.scalar(select(Position).where(Position.name == "Wallet EUR"))
    assert wallet.ccy == "USD"
    assert session.scalar(select(Position).where(Position.name == "Mystery")) is None
    report = render_report(result, "wallet.xlsx")
    assert "ccy_name_mismatch" in report and "unmapped_asset_type" in report


def test_instruments_and_invest_flags(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    btc = session.scalar(select(Instrument).where(Instrument.ticker == "bitcoin"))
    assert btc.asset_class == AssetClass.CRYPTO
    assert btc.price_source.value == "coingecko" and btc.external_id == "bitcoin"
    acme = session.scalar(select(Instrument).where(Instrument.ticker == "ACME"))
    assert acme.price_source.value == "manual" and acme.external_id is None

    flags = {p.name: p.in_invest_portfolio for p in session.scalars(select(Position))}
    assert flags["BND @ Broker"] is True  # all bonds, whatever the currency
    assert flags["RUSS @ Broker"] is True  # RUB share
    assert flags["ACME @ Broker"] is False  # USD share
    deposits = {
        p.ccy: p.in_invest_portfolio
        for p in session.scalars(select(Position).where(Position.asset_class == AssetClass.DEPOSIT))
    }
    assert deposits == {"RUB": True, "USD": False}
    assert flags["FND @ Broker"] is False


def test_base_currency_has_no_fx_row(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    assert "RUB" not in set(session.scalars(select(FxRate.ccy)))


def test_base_rate_other_than_one_is_flagged(session: Session, tmp_path: Path) -> None:
    path = build_workbook(tmp_path / "b.xlsx", rates={"RUB": 2.0, "USD": 80.0, "EUR": 90.0})
    result = import_workbook(session, path)
    assert "base_rate_not_one" in {a.category for a in result.anomalies}


def test_fx_rates_are_quantized_to_8_decimals_and_flagged(session: Session, tmp_path: Path) -> None:
    rates = {"RUB": 1.0, "USD": 80.123456785, "EUR": 90.0}
    result = import_workbook(session, build_workbook(tmp_path / "q.xlsx", rates=rates))
    usd = session.scalar(select(FxRate).where(FxRate.ccy == "USD"))
    assert usd.rate_to_base == D("80.12345679")
    assert "precision_loss" in {a.category for a in result.anomalies}
    # value_base uses the rate that was stored, not the longer one from the sheet.
    item = session.scalar(
        select(SnapshotItem).join(Position).where(Position.name == "ACME @ Broker")
    )
    assert item.fx_rate == D("80.12345679")
    assert item.value_base == (D("22.5") * D("80.12345679")).quantize(D("0.01"))


def test_fx_rates_stored_as_legacy_import(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    rows = session.scalars(select(FxRate)).all()
    assert {(r.ccy, r.rate_to_base, r.source) for r in rows} == {
        ("USD", D(80), FxSource.LEGACY_IMPORT),
        ("EUR", D(90), FxSource.LEGACY_IMPORT),
    }
    assert {r.date for r in rows} == {dt.date(2026, 1, 10)}


def test_missing_fx_rate_is_an_error_and_nothing_is_written(
    session: Session, tmp_path: Path
) -> None:
    path = build_workbook(tmp_path / "no_eur.xlsx", rates={"RUB": 1.0, "USD": 80.0})
    with pytest.raises(MissingFxRate) as exc:
        import_workbook(session, path)
    assert exc.value.ccy == "EUR"
    assert session.scalar(select(func.count()).select_from(Snapshot)) == 0
    assert session.scalar(select(func.count()).select_from(FxRate)) == 0


def test_refuses_non_empty_database_unless_reset(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    with pytest.raises(DatabaseNotEmpty):
        import_workbook(session, xlsx)
    result = import_workbook(session, xlsx, reset=True)
    assert result.positions == session.scalar(select(func.count()).select_from(Position))
    assert session.scalar(select(func.count()).select_from(Snapshot)) == 2


def test_reset_refuses_when_app_data_exists(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    session.add(
        Snapshot(date=dt.date(2026, 2, 1), status=SnapshotStatus.DRAFT, source=SnapshotSource.APP)
    )
    session.commit()
    with pytest.raises(ResetRefused, match="make backup"):
        import_workbook(session, xlsx, reset=True)
    assert session.scalar(select(func.count()).select_from(Snapshot)) == 3


def test_failed_reset_import_keeps_old_data(session: Session, xlsx: Path, tmp_path: Path) -> None:
    import_workbook(session, xlsx)
    bad = build_workbook(tmp_path / "no_eur.xlsx", rates={"RUB": 1.0, "USD": 80.0})
    with pytest.raises(MissingFxRate):
        import_workbook(session, bad, reset=True)
    assert session.scalar(select(func.count()).select_from(Snapshot)) == 2
    assert session.scalar(select(func.count()).select_from(Position)) > 0
    assert session.scalar(select(func.count()).select_from(FxRate)) == 2


def test_unreadable_workbook_does_not_wipe_database(session: Session, xlsx: Path) -> None:
    import_workbook(session, xlsx)
    broken = xlsx.with_name("broken.xlsx")
    wb = openpyxl.load_workbook(xlsx)
    wb["model"]["A64"] = "renamed"
    wb.save(broken)
    with pytest.raises(ImportFailed, match="layout"):
        import_workbook(session, broken, reset=True)
    assert session.scalar(select(func.count()).select_from(Snapshot)) == 2


def test_layout_change_is_detected(session: Session, xlsx: Path) -> None:
    wb = openpyxl.load_workbook(xlsx)
    wb["model"]["A64"] = "renamed"
    wb.save(xlsx)
    with pytest.raises(ImportFailed, match="layout"):
        parse_workbook(xlsx, CURRENCIES)


def test_position_level_rows_carry_the_position_flag_and_legacy_rows_are_false(
    session: Session, xlsx: Path
) -> None:
    import_workbook(session, xlsx)
    full = session.scalar(select(Snapshot).where(Snapshot.date == dt.date(2026, 1, 10)))
    legacy = session.scalar(select(Snapshot).where(Snapshot.date != dt.date(2026, 1, 10)))
    assert any(item.in_invest_portfolio for item in full.items)
    assert all(item.in_invest_portfolio == item.position.in_invest_portfolio for item in full.items)
    assert not any(item.in_invest_portfolio for item in legacy.items)
