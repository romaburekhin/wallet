"""Import the legacy "Wallet" Excel into the database.

`parse_workbook` only reads the file (no DB) and collects data-quality anomalies; `import_workbook`
writes everything in one transaction. Rows that look wrong are imported as-is and flagged in the
report, never silently fixed.
"""

import datetime as dt
import re
import warnings
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.models import Currency, FxRate, Instrument, Position, Snapshot, SnapshotItem
from app.schemas.enums import (
    AssetClass,
    FxSource,
    PriceOrigin,
    PriceSource,
    SnapshotSource,
    SnapshotStatus,
)
from app.services.catalog import default_in_invest_portfolio
from app.services.fx import require_rate
from app.services.valuation import value_base_of, value_ccy_of

MODEL_SHEET = "model"
DATES_ROW = 62
# Legacy per-class rows on `model`, verified by label in column A.
LEGACY_ROWS: dict[int, tuple[str, AssetClass]] = {
    63: ("shares", AssetClass.SHARE),
    64: ("bond", AssetClass.BOND),
    65: ("funds", AssetClass.FUND),
    66: ("AR", AssetClass.RECEIVABLE),
    67: ("Bank cash", AssetClass.BANK_CASH),
    68: ("Cash", AssetClass.CASH),
    69: ("Crypto", AssetClass.CRYPTO),
    70: ("Deposit", AssetClass.DEPOSIT),
}
LEGACY_TOTAL_ROW = 71  # only used to validate the import
LEGACY_TOTAL_TOLERANCE = Decimal("0.05")

ASSET_TYPE_MAP = {
    "bank cash": AssetClass.BANK_CASH,
    "cash": AssetClass.CASH,
    "deposit": AssetClass.DEPOSIT,
    "ar": AssetClass.RECEIVABLE,
}

# Known-good CoinGecko ids; every other crypto external_id is flagged for review.
KNOWN_COINGECKO_IDS = frozenset({"bitcoin", "ethereum", "cardano"})
ISIN_RE = re.compile(r"^[A-Z]{2}[A-Z0-9]{9}[0-9]$")
CELL_REF_RE = re.compile(r"\$?[A-Z]{1,3}\$?(\d+)")
SHEET_REF_RE = re.compile(r"(?:'[^']+'|\w+)!\$?[A-Z]{1,3}\$?\d+")
# Non-ISO spellings used in the sheet.
CCY_ALIASES = {"SRD": "RSD"}

TRUNCATE_SQL = (
    "TRUNCATE snapshot_revisions, snapshot_items, snapshots, fx_rates, "
    "positions, instrument_prices, instruments RESTART IDENTITY"
)


class ImportFailed(Exception):
    """The workbook (or the database) cannot be imported."""


class DatabaseNotEmpty(ImportFailed):
    """Refusing to import on top of existing data; use reset."""


class ResetRefused(ImportFailed):
    """--reset would destroy data that did not come from the importer."""


@dataclass
class Anomaly:
    category: str
    where: str
    message: str
    severity: str = "warning"  # "warning" or "info"


@dataclass
class ParsedInstrument:
    asset_class: AssetClass
    ticker: str
    isin: str | None
    name: str
    ccy: str
    price_source: PriceSource
    external_id: str | None


@dataclass
class ParsedPosition:
    name: str
    asset_class: AssetClass
    ccy: str
    institution: str | None
    counterparty: str | None
    comment: str | None
    in_invest_portfolio: bool
    source: str  # "sheet!row", for the report
    balance: Decimal | None = None  # balance-style positions
    qty: Decimal | None = None  # securities and crypto
    price: Decimal | None = None
    instrument: ParsedInstrument | None = None


@dataclass
class ParsedWorkbook:
    legacy: dict[dt.date, dict[AssetClass, Decimal]]
    legacy_totals: dict[dt.date, Decimal]
    positions: list[ParsedPosition]
    fx_rates: dict[str, Decimal]
    snapshot_date: dt.date
    anomalies: list[Anomaly] = field(default_factory=list)


@dataclass
class ImportResult:
    snapshot_date: dt.date
    legacy_snapshots: int
    instruments: int
    positions: int
    fx_rates: int
    items: int
    anomalies: list[Anomaly]


# --- cell helpers -------------------------------------------------------------------------


def _decimal(value: Any) -> Decimal | None:
    """Excel number -> Decimal via repr, so floats keep their shortest decimal form."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float):
        return Decimal(repr(value))
    return None


def _text(value: Any) -> str | None:
    if value is None:
        return None
    result = str(value).strip()
    return result or None


def _headers(sheet: Worksheet) -> dict[str, int]:
    return {
        str(cell.value).strip().lower(): cell.column
        for cell in sheet[1]
        if isinstance(cell.value, str) and cell.value.strip()
    }


def _num(
    value: Any, places: int, where: str, what: str, anomalies: list[Anomaly]
) -> Decimal | None:
    number = _decimal(value)
    if number is None:
        return None
    quantized = number.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    if abs(quantized - number) > Decimal("1e-9"):
        anomalies.append(
            Anomaly(
                "precision_loss",
                where,
                f"{what} {number} has more than {places} decimals and was rounded to {quantized}",
            )
        )
    return quantized


def _foreign_row_refs(formula: Any, own_row: int) -> bool:
    """True if a formula string references a cell on another row."""
    if not (isinstance(formula, str) and formula.startswith("=")):
        return False
    local = SHEET_REF_RE.sub("", formula)  # references into other sheets are not row shifts
    return any(int(row) != own_row for row in CELL_REF_RE.findall(local))


def _flag_formulas(
    formulas: Worksheet, row: int, where: str, label: str, anomalies: list[Anomaly]
) -> None:
    for col in range(1, formulas.max_column + 1):
        cell = formulas.cell(row, col)
        value = cell.value
        if not (isinstance(value, str) and value.startswith("=")):
            continue
        if _foreign_row_refs(value, row):
            anomalies.append(
                Anomaly(
                    "formula_other_row",
                    where,
                    f"{label}: {cell.coordinate} = {value} points at another row "
                    "(imported with the cached value)",
                )
            )
        if SHEET_REF_RE.search(value):
            anomalies.append(
                Anomaly(
                    "linked_formula",
                    where,
                    f"{label}: {cell.coordinate} = {value} is linked to another sheet "
                    "(imported with the cached value)",
                    "info",
                )
            )


# --- parsing ------------------------------------------------------------------------------


def _parse_legacy(
    sheet: Worksheet, anomalies: list[Anomaly]
) -> tuple[dict[dt.date, dict[AssetClass, Decimal]], dict[dt.date, Decimal]]:
    for row, (label, _cls) in LEGACY_ROWS.items():
        found = _text(sheet.cell(row, 1).value)
        if found is None or found.lower() != label.lower():
            raise ImportFailed(
                f"{MODEL_SHEET}!A{row} is {found!r}, expected {label!r}: the sheet layout changed"
            )
    total_label = _text(sheet.cell(LEGACY_TOTAL_ROW, 1).value)
    if total_label is None or total_label.lower() != "total":
        raise ImportFailed(
            f"{MODEL_SHEET}!A{LEGACY_TOTAL_ROW} is {total_label!r}, expected 'Total'"
        )

    columns: dict[dt.date, int] = {}
    column = 2
    while isinstance(sheet.cell(DATES_ROW, column).value, dt.datetime):
        date = sheet.cell(DATES_ROW, column).value.date()
        if date in columns:
            raise ImportFailed(f"Duplicate snapshot date {date} in {MODEL_SHEET} row {DATES_ROW}")
        columns[date] = column
        column += 1
    if not columns:
        raise ImportFailed(f"No snapshot dates found in {MODEL_SHEET} row {DATES_ROW}")

    legacy: dict[dt.date, dict[AssetClass, Decimal]] = {}
    totals: dict[dt.date, Decimal] = {}
    for date, col in columns.items():
        per_class: dict[AssetClass, Decimal] = {}
        for row, (_label, cls) in LEGACY_ROWS.items():
            raw = sheet.cell(row, col).value
            if raw is None:
                continue  # empty cell = no item
            value = _decimal(raw)
            if value is None:
                anomalies.append(
                    Anomaly(
                        "legacy_cell",
                        f"{MODEL_SHEET}!{sheet.cell(row, col).coordinate}",
                        f"Non-numeric value {raw!r} skipped",
                    )
                )
                continue
            per_class[cls] = value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)  # kopeck
        legacy[date] = per_class
        total = _decimal(sheet.cell(LEGACY_TOTAL_ROW, col).value)
        if total is not None:
            totals[date] = total
    return legacy, totals


def _validate_legacy_totals(
    legacy: dict[dt.date, dict[AssetClass, Decimal]],
    totals: dict[dt.date, Decimal],
    anomalies: list[Anomaly],
) -> None:
    bad = []
    for date, per_class in sorted(legacy.items()):
        if date not in totals:
            continue
        diff = sum(per_class.values(), Decimal(0)) - totals[date]
        if abs(diff) > LEGACY_TOTAL_TOLERANCE:
            bad.append((date, diff))
    if bad:
        listed = ", ".join(f"{d} ({diff:+})" for d, diff in bad[:10])
        anomalies.append(
            Anomaly(
                "legacy_total_mismatch",
                f"{MODEL_SHEET} rows 63-70 vs {LEGACY_TOTAL_ROW}",
                f"{len(bad)} date(s) where the class rows do not add up to Total "
                f"(tolerance {LEGACY_TOTAL_TOLERANCE}): {listed}",
            )
        )


def _parse_fx_rates(
    sheet: Worksheet, anomalies: list[Anomaly], base_ccy: str
) -> dict[str, Decimal]:
    """The manual rate table on `model` (header cells `CCY` / `ex_rate`)."""
    for row in range(1, 30):
        for col in range(1, 40):
            if sheet.cell(row, col).value == "CCY" and sheet.cell(row, col + 1).value == "ex_rate":
                rates: dict[str, Decimal] = {}
                r = row + 1
                while isinstance(sheet.cell(r, col).value, str):
                    code = sheet.cell(r, col).value.strip()
                    where = f"{MODEL_SHEET}!{sheet.cell(r, col + 1).coordinate}"
                    rate = _num(sheet.cell(r, col + 1).value, 8, where, f"{code} rate", anomalies)
                    if rate is None or rate <= 0:
                        raise ImportFailed(f"Invalid FX rate for {code} in {MODEL_SHEET} row {r}")
                    if code == base_ccy and rate != 1:
                        anomalies.append(
                            Anomaly(
                                "base_rate_not_one",
                                where,
                                f"The sheet has {code} = {rate}; the base currency is always 1 "
                                "and no fx_rates row is stored for it",
                            )
                        )
                    rates[code] = rate
                    r += 1
                return rates
    raise ImportFailed(f"FX rate table (CCY / ex_rate) not found on {MODEL_SHEET}")


def _check_ccy_vs_name(
    name: str, ccy: str, where: str, currencies: set[str], anomalies: list[Anomaly]
) -> None:
    words = {w.upper() for w in re.findall(r"[A-Za-z]+", name) if len(w) == 3}
    named = {CCY_ALIASES.get(w, w) for w in words if CCY_ALIASES.get(w, w) in currencies}
    if named and ccy not in named:
        anomalies.append(
            Anomaly(
                "ccy_name_mismatch",
                where,
                f"{name!r} has ccy {ccy} but its name says {', '.join(sorted(named))}",
            )
        )
    if "SRD" in words:
        anomalies.append(
            Anomaly(
                "non_iso_currency_name",
                where,
                f"{name!r} says SRD (Surinamese dollar); imported as {ccy} (Serbian dinar)",
                "info",
            )
        )


def _parse_st_assets(
    values: Worksheet,
    formulas: Worksheet,
    currencies: set[str],
    anomalies: list[Anomaly],
) -> list[ParsedPosition]:
    headers = _headers(values)
    for needed in ("account", "ccy", "brocker", "balance", "user", "asset_type"):
        if needed not in headers:
            raise ImportFailed(f"st_assets has no {needed!r} column")
    positions: list[ParsedPosition] = []
    seen: dict[tuple[str, str | None, str], int] = defaultdict(int)
    zero_balances: list[str] = []

    for row in range(2, values.max_row + 1):

        def cell(header: str, _row: int = row) -> Any:
            return values.cell(_row, headers[header]).value

        account = _text(cell("account"))
        if account is None:
            continue
        where = f"st_assets!{row}"
        ccy = _text(cell("ccy"))
        if ccy not in currencies:
            anomalies.append(
                Anomaly("skipped_row", where, f"{account!r}: unknown currency {ccy!r}, row skipped")
            )
            continue
        asset_type = _text(cell("asset_type"))
        asset_class = ASSET_TYPE_MAP.get((asset_type or "").lower())
        if asset_class is None:
            anomalies.append(
                Anomaly(
                    "unmapped_asset_type",
                    where,
                    f"{account!r}: asset_type {asset_type!r} cannot be mapped, row skipped",
                )
            )
            continue
        balance = _num(cell("balance"), 4, where, "balance", anomalies)
        if balance is None:
            anomalies.append(
                Anomaly("skipped_row", where, f"{account!r}: balance is empty or not a number")
            )
            continue

        user = _text(cell("user"))
        institution = _text(cell("brocker"))
        comment_col = headers["asset_type"] + 1
        comment = _text(values.cell(row, comment_col).value)
        is_ar = asset_class == AssetClass.RECEIVABLE
        counterparty = user if is_ar else None
        name = f"{account} - {user}" if user else account

        # Class follows the account's nature, not today's sign: only AR rows can become a
        # liability (negative balance, or a credit card). Negative bank cash stays bank_cash.
        credit_card = "credit card" in f"{comment or ''} {name}".lower()
        if is_ar and (balance < 0 or credit_card):
            if balance <= 0:
                anomalies.append(
                    Anomaly(
                        "reclassified_liability",
                        where,
                        f"{name!r} ({ccy}) is AR with balance {balance}"
                        f"{' (credit card)' if credit_card else ''}: imported as liability",
                        "info",
                    )
                )
                asset_class = AssetClass.LIABILITY
            else:
                anomalies.append(
                    Anomaly(
                        "credit_card_positive",
                        where,
                        f"{name!r} looks like a credit card but has a positive balance "
                        f"{balance}: kept as receivable",
                    )
                )
        elif balance < 0:
            anomalies.append(
                Anomaly(
                    "negative_balance",
                    where,
                    f"{name!r} ({ccy}) is {asset_class.value} with a negative balance {balance}: "
                    "kept in its class",
                )
            )
        if balance == 0:
            zero_balances.append(name)

        key = (name, institution, ccy)
        seen[key] += 1
        if seen[key] > 1:
            unique_name = f"{name} #{seen[key]}"
            anomalies.append(
                Anomaly(
                    "duplicate_position",
                    where,
                    f"{name!r} / {institution} / {ccy} appears more than once; "
                    f"renamed to {unique_name!r} (unique key is name + institution + ccy)",
                )
            )
            name = unique_name

        _check_ccy_vs_name(account, ccy, where, currencies, anomalies)
        _flag_formulas(formulas, row, where, name, anomalies)
        positions.append(
            ParsedPosition(
                name=name,
                asset_class=asset_class,
                ccy=ccy,
                institution=institution,
                counterparty=counterparty,
                comment=comment,
                in_invest_portfolio=default_in_invest_portfolio(asset_class, ccy),
                source=where,
                balance=balance,
            )
        )
    if zero_balances:
        anomalies.append(
            Anomaly(
                "zero_balance",
                "st_assets",
                f"{len(zero_balances)} account(s) have a zero balance (imported with value 0): "
                + "; ".join(zero_balances),
                "info",
            )
        )
    return positions


@dataclass(frozen=True)
class _SecuritySheet:
    sheet: str
    asset_class: AssetClass
    ticker: str
    qty: str
    price: str
    value: str
    broker: str = "brocker"
    ccy: str = "ccy"
    isin: str | None = None


SECURITY_SHEETS = (
    _SecuritySheet("shares", AssetClass.SHARE, "ticket", "qnt", "price", "val"),
    _SecuritySheet("bonds", AssetClass.BOND, "ticket", "qnt", "price", "val", isin="isin"),
    _SecuritySheet("funds", AssetClass.FUND, "ticket", "qnt", "price", "val"),
    _SecuritySheet("crypto", AssetClass.CRYPTO, "ticket", "qnt", "price", "val"),
)


def _parse_securities(
    spec: _SecuritySheet,
    values: Worksheet,
    formulas: Worksheet,
    currencies: set[str],
    anomalies: list[Anomaly],
) -> list[ParsedPosition]:
    headers = _headers(values)
    required = [spec.ticker, spec.qty, spec.price, spec.broker, spec.ccy]
    for needed in required:
        if needed not in headers:
            raise ImportFailed(f"{spec.sheet} has no {needed!r} column")
    positions: list[ParsedPosition] = []
    seen: dict[tuple[str, str | None, str], int] = defaultdict(int)

    for row in range(2, values.max_row + 1):

        def cell(header: str, _row: int = row) -> Any:
            return values.cell(_row, headers[header]).value

        ticker = _text(cell(spec.ticker))
        if ticker is None:
            continue
        where = f"{spec.sheet}!{row}"
        ccy = _text(cell(spec.ccy)) if isinstance(cell(spec.ccy), str) else None
        broker = _text(cell(spec.broker))
        qty = _num(cell(spec.qty), 8, where, "qty", anomalies)
        if ccy not in currencies or broker is None or qty is None:
            anomalies.append(
                Anomaly(
                    "skipped_row",
                    where,
                    f"{ticker!r} is not a valid holding row (ccy={cell(spec.ccy)!r}, "
                    f"brocker={cell(spec.broker)!r}, qty={cell(spec.qty)!r}): not imported",
                )
            )
            continue
        price = _num(cell(spec.price), 8, where, "price", anomalies)

        if qty == 0:
            anomalies.append(Anomaly("zero_quantity", where, f"{ticker!r} has quantity 0", "info"))
        if price is None and qty != 0:
            anomalies.append(
                Anomaly("missing_price", where, f"{ticker!r} has quantity {qty} but no price")
            )
            continue
        if price is None:
            anomalies.append(
                Anomaly("missing_price", where, f"{ticker!r} has no price (quantity is 0)", "info")
            )

        isin = _text(cell(spec.isin)) if spec.isin and spec.isin in headers else None
        if isin and not ISIN_RE.match(isin):
            anomalies.append(
                Anomaly("invalid_isin", where, f"{ticker!r}: {isin!r} is not a valid ISIN format")
            )

        external_id = None
        price_source = PriceSource.MANUAL
        if spec.asset_class == AssetClass.CRYPTO:
            price_source = PriceSource.COINGECKO
            external_id = ticker.lower()
            if external_id not in KNOWN_COINGECKO_IDS:
                anomalies.append(
                    Anomaly(
                        "unverified_external_id",
                        where,
                        f"{ticker!r}: external_id {external_id!r} is the sheet name, not a "
                        "verified CoinGecko id; check before enabling auto prices",
                        "info",
                    )
                )

        # The sheet's own value column is cached by Excel: cross-check it against qty x price.
        cached_value = _decimal(cell(spec.value)) if spec.value in headers else None
        if cached_value is not None and price is not None:
            computed = qty * price
            if abs(computed - cached_value) > Decimal("0.01"):
                anomalies.append(
                    Anomaly(
                        "value_mismatch",
                        where,
                        f"{ticker!r}: sheet value {cached_value} differs from qty x price "
                        f"{computed}",
                    )
                )
        _flag_formulas(formulas, row, where, repr(ticker), anomalies)

        name = f"{ticker} @ {broker}"
        key = (name, broker, ccy)
        seen[key] += 1
        if seen[key] > 1:
            unique_name = f"{name} #{seen[key]}"
            anomalies.append(
                Anomaly(
                    "duplicate_position",
                    where,
                    f"{name!r} / {ccy} appears more than once; renamed to {unique_name!r}",
                )
            )
            name = unique_name
        positions.append(
            ParsedPosition(
                name=name,
                asset_class=spec.asset_class,
                ccy=ccy,
                institution=broker,
                counterparty=None,
                comment=None,
                in_invest_portfolio=default_in_invest_portfolio(spec.asset_class, ccy),
                source=where,
                qty=qty,
                price=price,
                instrument=ParsedInstrument(
                    asset_class=spec.asset_class,
                    ticker=ticker,
                    isin=isin,
                    name=ticker,
                    ccy=ccy,
                    price_source=price_source,
                    external_id=external_id,
                ),
            )
        )
    return positions


def _load(path: Path, data_only: bool) -> openpyxl.Workbook:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # pivot-cache relationship warnings from Google export
        return openpyxl.load_workbook(path, data_only=data_only)


def parse_workbook(path: Path, currencies: set[str], base_ccy: str = "RUB") -> ParsedWorkbook:
    """Read the Excel. `currencies` are the codes known to the database."""
    values_wb = _load(path, data_only=True)
    formulas_wb = _load(path, data_only=False)
    anomalies: list[Anomaly] = []
    for name in (MODEL_SHEET, "st_assets", *(s.sheet for s in SECURITY_SHEETS)):
        if name not in values_wb.sheetnames:
            raise ImportFailed(f"Sheet {name!r} not found in {path.name}")

    legacy, totals = _parse_legacy(values_wb[MODEL_SHEET], anomalies)
    _validate_legacy_totals(legacy, totals, anomalies)
    fx_rates = _parse_fx_rates(values_wb[MODEL_SHEET], anomalies, base_ccy)

    positions = _parse_st_assets(
        values_wb["st_assets"], formulas_wb["st_assets"], currencies, anomalies
    )
    for spec in SECURITY_SHEETS:
        positions.extend(
            _parse_securities(
                spec, values_wb[spec.sheet], formulas_wb[spec.sheet], currencies, anomalies
            )
        )
    return ParsedWorkbook(
        legacy=legacy,
        legacy_totals=totals,
        positions=positions,
        fx_rates=fx_rates,
        snapshot_date=max(legacy),
        anomalies=anomalies,
    )


# --- database -----------------------------------------------------------------------------


def _is_database_empty(session: Session) -> bool:
    for model in (Instrument, Position, Snapshot, FxRate):
        if session.scalar(select(func.count()).select_from(model)):
            return False
    return True


def _check_reset_allowed(session: Session) -> None:
    """Reset only wipes importer data: refuse if the app has created snapshots."""
    app_snapshots = session.scalar(
        select(func.count()).select_from(Snapshot).where(Snapshot.source == SnapshotSource.APP)
    )
    if app_snapshots:
        raise ResetRefused(
            f"Refusing to reset: the database has {app_snapshots} app snapshot(s) "
            "that did not come from the importer. "
            "Run `make backup` first and clear them by hand if you really want to start over."
        )


def import_workbook(session: Session, path: Path, *, reset: bool = False) -> ImportResult:
    """Import everything in one transaction. Refuses a non-empty database unless `reset`.

    The workbook is parsed first, so a bad file never touches existing data.
    """
    currencies = set(session.scalars(select(Currency.code)))
    base = session.scalar(select(Currency.code).where(Currency.is_base))
    if base is None:
        raise ImportFailed("No base currency in the database (migrations not applied?)")
    parsed = parse_workbook(path, currencies, base)
    date = parsed.snapshot_date

    try:
        if not _is_database_empty(session):
            if not reset:
                raise DatabaseNotEmpty(
                    "The database already has imported data. Re-run with --reset to wipe it first."
                )
            _check_reset_allowed(session)
            session.execute(text(TRUNCATE_SQL))
            session.expunge_all()  # ids restart at 1: drop stale identities

        # FX rates for the position-level snapshot. A missing rate raises MissingFxRate.
        for position in parsed.positions:
            require_rate(parsed.fx_rates, position.ccy, date, base)
        unknown = set(parsed.fx_rates) - currencies
        if unknown:
            raise ImportFailed(f"FX table has unsupported currencies: {sorted(unknown)}")
        stored_rates = {c: r for c, r in parsed.fx_rates.items() if c != base}
        for ccy, rate in sorted(stored_rates.items()):
            session.add(
                FxRate(date=date, ccy=ccy, rate_to_base=rate, source=FxSource.LEGACY_IMPORT)
            )

        # Instruments (one per ticker + currency), then positions that point at them.
        instruments: dict[tuple[str, str], Instrument] = {}
        for parsed_position in parsed.positions:
            pi = parsed_position.instrument
            if pi is None:
                continue
            existing = instruments.get((pi.ticker, pi.ccy))
            if existing is None:
                instruments[(pi.ticker, pi.ccy)] = Instrument(
                    asset_class=pi.asset_class,
                    ticker=pi.ticker,
                    isin=pi.isin,
                    name=pi.name,
                    ccy=pi.ccy,
                    price_source=pi.price_source,
                    external_id=pi.external_id,
                )
            elif existing.asset_class != pi.asset_class:
                raise ImportFailed(
                    f"{parsed_position.source}: ticker {pi.ticker} {pi.ccy} is used by "
                    "two asset classes"
                )
        session.add_all(instruments.values())
        session.flush()

        position_rows: list[tuple[ParsedPosition, Position]] = []
        for parsed_position in parsed.positions:
            pi = parsed_position.instrument
            row = Position(
                name=parsed_position.name,
                asset_class=parsed_position.asset_class,
                ccy=parsed_position.ccy,
                institution=parsed_position.institution,
                instrument_id=instruments[(pi.ticker, pi.ccy)].id if pi else None,
                counterparty=parsed_position.counterparty,
                in_invest_portfolio=parsed_position.in_invest_portfolio,
                comment=parsed_position.comment,
            )
            position_rows.append((parsed_position, row))
        session.add_all(row for _, row in position_rows)
        session.flush()

        # Legacy snapshots, except the date that gets a full position-level snapshot.
        now = dt.datetime.now(dt.UTC)
        for legacy_date, per_class in sorted(parsed.legacy.items()):
            if legacy_date == date:
                continue
            snapshot = Snapshot(
                date=legacy_date,
                status=SnapshotStatus.FINAL,
                source=SnapshotSource.LEGACY_IMPORT,
                note="Imported from Excel (per asset class)",
                finalized_at=now,
            )
            for cls, value in per_class.items():
                snapshot.items.append(
                    SnapshotItem(
                        position_id=None,
                        asset_class=cls,
                        qty=None,
                        price=None,
                        ccy=base,
                        fx_rate=Decimal(1),
                        value_ccy=value,
                        value_base=value,
                    )
                )
            session.add(snapshot)

        # Position-level snapshot: replaces the legacy aggregate column for the same date.
        full = Snapshot(
            date=date,
            status=SnapshotStatus.FINAL,
            source=SnapshotSource.LEGACY_IMPORT,
            note="Imported from Excel (positions)",
            finalized_at=now,
        )
        item_count = 0
        for parsed_position, row in position_rows:
            fx_rate = require_rate(parsed.fx_rates, parsed_position.ccy, date, base)
            value_ccy = value_ccy_of(
                qty=parsed_position.qty,
                price=parsed_position.price,
                balance=parsed_position.balance,
            )
            full.items.append(
                SnapshotItem(
                    position_id=row.id,
                    asset_class=row.asset_class,
                    qty=parsed_position.qty,
                    price=parsed_position.price,
                    ccy=row.ccy,
                    fx_rate=fx_rate,
                    value_ccy=value_ccy,
                    value_base=value_base_of(value_ccy, fx_rate, row.return_pct),
                    return_pct=row.return_pct,
                    in_invest_portfolio=parsed_position.in_invest_portfolio,
                    # Prices from the sheet were typed by hand (same as the migration's backfill).
                    price_origin=PriceOrigin.MANUAL if parsed_position.price is not None else None,
                )
            )
            item_count += 1
        session.add(full)
        session.commit()
    except Exception as error:
        session.rollback()
        # Lets the CLI still write a report with the anomalies found before the failure.
        error.anomalies = parsed.anomalies  # type: ignore[attr-defined]
        raise

    return ImportResult(
        snapshot_date=date,
        legacy_snapshots=len(parsed.legacy) - 1,
        instruments=len(instruments),
        positions=len(position_rows),
        fx_rates=len(stored_rates),
        items=item_count,
        anomalies=parsed.anomalies,
    )


# --- report -------------------------------------------------------------------------------


def _anomaly_sections(anomalies: list[Anomaly]) -> list[str]:
    by_category: dict[str, list[Anomaly]] = defaultdict(list)
    for anomaly in anomalies:
        by_category[anomaly.category].append(anomaly)
    lines: list[str] = []
    for category in sorted(by_category, key=lambda c: (by_category[c][0].severity, c)):
        items = by_category[category]
        lines += ["", f"## {category} ({items[0].severity}, {len(items)})", ""]
        lines += [f"- `{a.where}`: {a.message}" for a in items]
    if not by_category:
        lines += ["", "No anomalies found."]
    return lines


def render_failure_report(error: Exception, source_name: str) -> str:
    """Report for a failed import: the error plus any anomalies found before it."""
    anomalies: list[Anomaly] = getattr(error, "anomalies", [])
    lines = [
        "# Import report (FAILED)",
        "",
        f"Source: `{source_name}`. Generated {dt.datetime.now().isoformat(timespec='seconds')}.",
        "",
        f"**Import failed, nothing was written:** {error}",
        *_anomaly_sections(anomalies),
    ]
    return "\n".join(lines) + "\n"


def render_report(result: ImportResult, source_name: str) -> str:
    """Markdown data-quality report. Contains real numbers: keep it out of git."""
    lines = [
        "# Import report",
        "",
        f"Source: `{source_name}`. Generated {dt.datetime.now().isoformat(timespec='seconds')}.",
        "",
        "## Summary",
        "",
        f"- Position-level snapshot date: {result.snapshot_date} "
        "(replaces the legacy aggregate column for that date)",
        f"- Legacy per-class snapshots: {result.legacy_snapshots}",
        f"- Instruments: {result.instruments}",
        f"- Positions: {result.positions}",
        f"- Snapshot items in the position-level snapshot: {result.items}",
        f"- FX rates stored: {result.fx_rates} (source legacy_import)",
        f"- Anomalies: {sum(a.severity == 'warning' for a in result.anomalies)} warning(s), "
        f"{sum(a.severity == 'info' for a in result.anomalies)} info",
        "",
        "Rows are imported as-is and flagged here; nothing was silently fixed.",
    ]
    lines += _anomaly_sections(result.anomalies)
    return "\n".join(lines) + "\n"
