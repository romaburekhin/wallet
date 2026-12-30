"""Demo data: a deterministic, entirely invented portfolio that a fresh database starts with.

Every value comes from `random.Random(SEED)`; nothing is read from the database or derived from
anyone's real figures. Dates are relative to the day of seeding: the history ends on the last
Saturday on or before `today`, so the demo never looks stale.

Shape (like the imported spreadsheet): about two years of weekly final snapshots, the oldest only
per asset class, the newest `POSITION_WEEKS` with a row per position, FX rates for every week,
and an open draft for the current week. Plus a plan for the current year and interest entries.

Weeks that have rows per position obey the check-in rules: they go through the same row
validation and FX lookup as a real check-in (`checkin.validate_row_fields`, `require_rate`).
Instruments are made up and priced by hand (`price_source = manual`), so the demo never needs the
network.
"""

import datetime as dt
import random
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    FxRate,
    IncomeCategory,
    Instrument,
    InterestEntry,
    Position,
    Snapshot,
    SnapshotItem,
)
from app.schemas.enums import (
    AssetClass,
    DataMode,
    FxSource,
    PriceOrigin,
    PriceSource,
    SnapshotSource,
    SnapshotStatus,
)
from app.schemas.plan import PlanParams
from app.services import checkin, plans
from app.services.app_state import has_data, lock_state
from app.services.catalog import SECURITY_CLASSES
from app.services.errors import Conflict
from app.services.fx import require_rate
from app.services.valuation import value_base_of, value_ccy_of

SEED = 20261207
FINAL_WEEKS = 104
"""Final weeks before the draft: about two years."""
POSITION_WEEKS = 9
"""The newest final weeks that have a row per position; older ones are per asset class."""
BASE = "RUB"
FOREIGN = ("USD", "EUR", "CNY", "GBP")
INVEST_CLASSES = frozenset({AssetClass.DEPOSIT, AssetClass.BOND, AssetClass.SHARE, AssetClass.FUND})

_DRAFT = FINAL_WEEKS  # week index of the draft; 0 is the oldest final
_FIRST_POSITION_WEEK = FINAL_WEEKS - POSITION_WEEKS


def last_saturday(today: dt.date) -> dt.date:
    """The latest Saturday on or before `today`."""
    return today - dt.timedelta(days=(today.weekday() - 5) % 7)


# --- invented market -------------------------------------------------------------------------


@dataclass(frozen=True)
class _InstrumentSpec:
    asset_class: AssetClass
    ticker: str
    name: str
    ccy: str
    face_value: Decimal | None = None
    maturity_date: dt.date | None = None
    put_date: dt.date | None = None


_INSTRUMENTS: dict[str, _InstrumentSpec] = {
    "bank": _InstrumentSpec(AssetClass.SHARE, "DLBK", "Large Bank", "RUB"),
    "search": _InstrumentSpec(AssetClass.SHARE, "DSRC", "Search Corp", "RUB"),
    "gov": _InstrumentSpec(
        AssetClass.BOND,
        "DGOV38",
        "Government bond 2038",
        "RUB",
        Decimal("1000"),
        maturity_date=dt.date(2038, 5, 19),
        put_date=dt.date(2031, 5, 21),  # earlier than maturity: the demo shows the marker
    ),
    "euro": _InstrumentSpec(
        AssetClass.BOND,
        "DEUR27",
        "Corporate eurobond 2027",
        "USD",
        Decimal("100"),
        maturity_date=dt.date(2027, 12, 15),
    ),
    "index": _InstrumentSpec(AssetClass.FUND, "DIDX", "Index fund", "RUB"),
    "coin": _InstrumentSpec(AssetClass.CRYPTO, "DGC", "Digital coin", "USD"),
}


@dataclass(frozen=True)
class _PositionSpec:
    key: str
    name: str
    asset_class: AssetClass
    ccy: str
    institution: str | None = None
    counterparty: str | None = None
    comment: str | None = None
    instrument: str | None = None
    active: bool = True
    matures_in_days: int | None = None
    """Deposits only: the maturity date, counted from the day of seeding."""
    return_pct: int = 100
    """Receivables only: the expected chance of getting the money back."""


_POSITIONS: tuple[_PositionSpec, ...] = (
    _PositionSpec("debit", "Debit card", AssetClass.BANK_CASH, "RUB", "Everyday Bank"),
    _PositionSpec("savings", "Savings account", AssetClass.DEPOSIT, "RUB", "Large Bank"),
    _PositionSpec(
        "cny_dep",
        "Yuan deposit",
        AssetClass.DEPOSIT,
        "CNY",
        "Large Bank",
        matures_in_days=200,
    ),
    _PositionSpec("cash_usd", "Cash dollars", AssetClass.CASH, "USD"),
    _PositionSpec("euro", "Euro account", AssetClass.BANK_CASH, "EUR", "Wise"),
    _PositionSpec("alipay", "Alipay", AssetClass.BANK_CASH, "CNY", "Alipay"),
    _PositionSpec("gbp", "Pound account", AssetClass.BANK_CASH, "GBP", "City Bank"),
    _PositionSpec(
        "loan",
        "Loan to Alex",
        AssetClass.RECEIVABLE,
        "RUB",
        counterparty="Alex",
        comment="repaid in instalments",
        return_pct=80,
    ),
    _PositionSpec("mortgage", "Mortgage", AssetClass.LIABILITY, "RUB", "Large Bank"),
    _PositionSpec("card", "Credit card", AssetClass.LIABILITY, "RUB", "Everyday Bank"),
    _PositionSpec(
        "bank", "Large Bank shares", AssetClass.SHARE, "RUB", "Brokerage", instrument="bank"
    ),
    _PositionSpec(
        "search", "Search Corp shares", AssetClass.SHARE, "RUB", "Brokerage", instrument="search"
    ),
    _PositionSpec(
        "gov", "Government bond 2038", AssetClass.BOND, "RUB", "Brokerage", instrument="gov"
    ),
    _PositionSpec(
        "euro_bond", "Eurobond 2027", AssetClass.BOND, "USD", "Brokerage", instrument="euro"
    ),
    _PositionSpec("index", "Index fund", AssetClass.FUND, "RUB", "Brokerage", instrument="index"),
    _PositionSpec(
        "coin", "Digital coin", AssetClass.CRYPTO, "USD", "Wallet app", instrument="coin"
    ),
    _PositionSpec(
        "old",
        "Old e-wallet",
        AssetClass.BANK_CASH,
        "RUB",
        "Old e-wallet",
        comment="closed",
        active=False,
    ),
)


class _Cell(NamedTuple):
    """One position in one week, in its own currency: `qty` and `price` for securities, else
    `balance`. A week without a cell means the position did not exist (or was closed)."""

    qty: Decimal | None = None
    price: Decimal | None = None
    balance: Decimal | None = None


_Series = list[_Cell | None]  # indexed by week, 0..FINAL_WEEKS (the last one is the draft)
_WEEKS = FINAL_WEEKS + 1


def _noise(rng: random.Random, sigma: str) -> Decimal:
    """A normal draw scaled by `sigma`, as a Decimal (the only place a float is turned into one)."""
    return Decimal(repr(round(rng.gauss(0, 1), 6))) * Decimal(sigma)


def _whole(value: Decimal) -> Decimal:
    return value.quantize(Decimal(1), rounding=ROUND_HALF_UP)


def _round_to(value: Decimal, step: int) -> Decimal:
    return _whole(value / step) * step


def _balances(values: list[Decimal | None]) -> _Series:
    return [None if value is None else _Cell(balance=value) for value in values]


def _mean_reverting(
    rng: random.Random, start: str, mean: str, pull: str, sigma: str, floor: str
) -> _Series:
    """A current-account balance that wanders around `mean`."""
    value = Decimal(start)
    values: list[Decimal | None] = []
    for _ in range(_WEEKS):
        values.append(value)
        value += (Decimal(mean) - value) * Decimal(pull) + _noise(rng, sigma)
        value = _round_to(max(value, Decimal(floor)), 10)
    return _balances(values)


def _growing(
    start: str,
    weekly_rate: str,
    top_up: str,
    every: int,
    events: dict[int, int],
    first: int = 0,
) -> _Series:
    """A deposit: interest every week, a regular top-up and a few one-off movements."""
    value = Decimal(start)
    values: list[Decimal | None] = [None] * first
    for week in range(first, _WEEKS):
        values.append(value)
        value = value * (1 + Decimal(weekly_rate))
        if (week - first) % every == every - 1:
            value += Decimal(top_up)
        value += events.get(week, 0)
        value = _whole(value)
    return _balances(values)


def _stepped(
    rng: random.Random, start: str, sigma: str, every: int, floor: str, step: int, first: int = 0
) -> _Series:
    """A balance that changes by a random amount every `every` weeks and is flat in between."""
    value = Decimal(start)
    values: list[Decimal | None] = [None] * first
    for week in range(first, _WEEKS):
        values.append(value)
        if (week - first) % every == every - 1:
            value = _round_to(max(value + _noise(rng, sigma), Decimal(floor)), step)
    return _balances(values)


def _scheduled(start: str, every: int, delta: str, limit: str, descending: bool) -> _Series:
    """A balance moved by a fixed `delta` every `every` weeks until it reaches `limit`."""
    value = Decimal(start)
    values: list[Decimal | None] = []
    for week in range(_WEEKS):
        values.append(value)
        if week % every == every - 1:
            value = (
                max(value + Decimal(delta), Decimal(limit))
                if descending
                else min(value + Decimal(delta), Decimal(limit))
            )
    return _balances(values)


def _card(rng: random.Random) -> _Series:
    """A credit card balance (negative): a different small debt every week."""
    return _balances(
        [-Decimal(rng.randint(8, 85) * 1000 + rng.randint(0, 9) * 100) for _ in range(_WEEKS)]
    )


def _old_wallet() -> _Series:
    """Closed three weeks into the position-level history: no row after that."""
    last = _FIRST_POSITION_WEEK + 2
    return [
        None if week > last else _Cell(balance=Decimal(1300 if week == last else 5200))
        for week in range(_WEEKS)
    ]


def _priced(
    rng: random.Random,
    qty: str,
    buy_every: int,
    buy_qty: str,
    price: str,
    drift: str,
    sigma: str,
    floor: str,
    qty_places: int = 0,
) -> _Series:
    """A security: a price that follows a random walk and a quantity that grows by regular buys."""
    quantity = Decimal(qty)
    current = Decimal(price)
    cells: _Series = []
    for week in range(_WEEKS):
        cells.append(_Cell(qty=quantity, price=current))
        current *= 1 + Decimal(drift) + _noise(rng, sigma)
        current = max(current, Decimal(floor)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if buy_every and week % buy_every == buy_every - 1:
            quantity += Decimal(buy_qty)
            quantity = quantity.quantize(Decimal(1).scaleb(-qty_places))
    return cells


def _simulate(rng: random.Random) -> dict[str, _Series]:
    """Every position's weekly holdings in its own currency. The order of draws is fixed."""
    return {
        "debit": _mean_reverting(rng, "620000", "650000", "0.15", "55000", "60000"),
        "savings": _growing("800000", "0.0021", "15000", 4, {58: -300000, 80: 150000}),
        "cny_dep": _growing("22000", "0.0012", "1000", 8, {}),
        "cash_usd": _stepped(rng, "4200", "300", 10, "1000", 50),
        "euro": _stepped(rng, "5200", "400", 6, "1500", 10),
        "alipay": _stepped(rng, "3400", "900", 3, "400", 100),
        "gbp": _stepped(rng, "1900", "260", 5, "300", 10, first=46),
        "loan": _scheduled("340000", 6, "-20000", "80000", descending=True),
        "mortgage": _scheduled("-900000", 4, "12000", "-400000", descending=False),
        "card": _card(rng),
        "bank": _priced(rng, "2400", 13, "100", "245", "0.0007", "0.028", "40"),
        "search": _priced(rng, "140", 17, "10", "3900", "0.0003", "0.03", "500"),
        "gov": _priced(rng, "420", 9, "30", "880", "0.0003", "0.004", "600"),
        "euro_bond": _priced(rng, "60", 0, "0", "96.5", "0.0002", "0.003", "80"),
        "index": _priced(rng, "24000", 5, "1200", "18.4", "0.0009", "0.014", "5"),
        "coin": _priced(rng, "0.045", 0, "0", "31000", "0.0004", "0.05", "8000", qty_places=4),
        "old": _old_wallet(),
    }


def _simulate_fx(rng: random.Random) -> dict[str, list[Decimal]]:
    """Weekly RUB rates for the foreign currencies: invented random walks."""
    params = {
        "USD": ("84.5", "0.0004", "0.011"),
        "EUR": ("91.8", "0.0003", "0.010"),
        "CNY": ("11.65", "0.0004", "0.009"),
        "GBP": ("106.4", "0.0002", "0.011"),
    }
    rates: dict[str, list[Decimal]] = {ccy: [] for ccy in FOREIGN}
    current = {ccy: Decimal(start) for ccy, (start, _, _) in params.items()}
    for _ in range(_WEEKS):
        for ccy in FOREIGN:
            rates[ccy].append(current[ccy].quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))
            _, drift, sigma = params[ccy]
            step = 1 + Decimal(drift) + _noise(rng, sigma)
            low, high = (
                Decimal(params[ccy][0]) * Decimal("0.7"),
                Decimal(params[ccy][0]) * Decimal("1.4"),
            )
            current[ccy] = min(max(current[ccy] * step, low), high)
    return rates


# --- writing ---------------------------------------------------------------------------------


def _fx_lookup(fx: dict[str, list[Decimal]], week: int) -> dict[str, Decimal]:
    return {ccy: fx[ccy][week] for ccy in FOREIGN}


def _value_ccy(spec: _PositionSpec, cell: _Cell) -> Decimal:
    if spec.asset_class in SECURITY_CLASSES:
        return value_ccy_of(qty=cell.qty, price=cell.price)
    return value_ccy_of(balance=cell.balance)


def _item(
    spec: _PositionSpec,
    position: Position,
    cell: _Cell,
    snapshot_id: int,
    rates: dict[str, Decimal],
    date: dt.date,
    origin: PriceOrigin,
) -> SnapshotItem:
    """A position-level row, validated like a check-in row."""
    is_security = spec.asset_class in SECURITY_CLASSES
    checkin.validate_row_fields(
        spec.asset_class,
        cell.qty,
        cell.price,
        None if is_security else cell.balance,
    )
    fx_rate = require_rate(rates, spec.ccy, date, BASE)
    value_ccy = _value_ccy(spec, cell)
    return SnapshotItem(
        snapshot_id=snapshot_id,
        position_id=position.id,
        asset_class=spec.asset_class,
        qty=cell.qty,
        price=cell.price,
        ccy=spec.ccy,
        fx_rate=fx_rate,
        value_ccy=value_ccy,
        value_base=value_base_of(value_ccy, fx_rate, position.return_pct),
        return_pct=position.return_pct,
        in_invest_portfolio=position.in_invest_portfolio,
        price_origin=origin if is_security else None,
    )


def _finalized_at(date: dt.date) -> dt.datetime:
    return dt.datetime.combine(date, dt.time(18, 0), tzinfo=dt.UTC)


def _write_market(session: Session, today: dt.date) -> dict[str, Position]:
    instruments: dict[str, Instrument] = {}
    for key, instrument_spec in _INSTRUMENTS.items():
        instruments[key] = Instrument(
            asset_class=instrument_spec.asset_class,
            ticker=instrument_spec.ticker,
            name=instrument_spec.name,
            ccy=instrument_spec.ccy,
            face_value=instrument_spec.face_value,
            price_source=PriceSource.MANUAL,
            maturity_date=instrument_spec.maturity_date,
            put_date=instrument_spec.put_date,
            dates_manual=instrument_spec.asset_class == AssetClass.BOND,
        )
    session.add_all(instruments.values())
    session.flush()
    positions: dict[str, Position] = {}
    for spec in _POSITIONS:
        positions[spec.key] = Position(
            name=spec.name,
            asset_class=spec.asset_class,
            ccy=spec.ccy,
            institution=spec.institution,
            instrument_id=instruments[spec.instrument].id if spec.instrument else None,
            counterparty=spec.counterparty,
            in_invest_portfolio=spec.asset_class in INVEST_CLASSES,
            is_active=spec.active,
            comment=spec.comment,
            return_pct=spec.return_pct,
            maturity_date=(
                None
                if spec.matures_in_days is None
                else today + dt.timedelta(days=spec.matures_in_days)
            ),
        )
    session.add_all(positions.values())
    session.flush()
    return positions


def _write_weeks(
    session: Session,
    dates: list[dt.date],
    fx: dict[str, list[Decimal]],
    series: dict[str, _Series],
    positions: dict[str, Position],
) -> list[Decimal]:
    """FX rates, class-level and position-level final weeks and the draft. Returns the
    investment-portfolio value (flagged rows) of each final week for the plan."""
    specs = {spec.key: spec for spec in _POSITIONS}
    invest_value: list[Decimal] = []
    for week, date in enumerate(dates):
        source = FxSource.LEGACY_IMPORT if week < _FIRST_POSITION_WEEK else FxSource.MANUAL
        for ccy in FOREIGN:
            session.add(FxRate(date=date, ccy=ccy, rate_to_base=fx[ccy][week], source=source))
        rates = _fx_lookup(fx, week)

        def cell_of(key: str, week: int = week) -> _Cell | None:
            return series[key][week]

        if week < _FIRST_POSITION_WEEK:
            per_class: dict[AssetClass, Decimal] = {}  # full amounts in the base currency
            shares: dict[AssetClass, int] = {}  # one receivable, so one share per class
            invested = Decimal(0)
            for key, spec in specs.items():
                cell = cell_of(key)
                if cell is None:
                    continue
                value = value_base_of(
                    _value_ccy(spec, cell), require_rate(rates, spec.ccy, date, BASE), 100
                )
                shares[spec.asset_class] = spec.return_pct
                per_class[spec.asset_class] = per_class.get(spec.asset_class, Decimal(0)) + value
                if spec.asset_class in INVEST_CLASSES:
                    invested += value
            invest_value.append(invested)
            snapshot = Snapshot(
                date=date,
                status=SnapshotStatus.FINAL,
                source=SnapshotSource.LEGACY_IMPORT,
                finalized_at=_finalized_at(date),
            )
            for asset_class in AssetClass:
                if asset_class not in per_class:
                    continue
                snapshot.items.append(
                    SnapshotItem(
                        position_id=None,
                        asset_class=asset_class,
                        ccy=BASE,
                        fx_rate=Decimal(1),
                        value_ccy=per_class[asset_class],
                        value_base=value_base_of(
                            per_class[asset_class], Decimal(1), shares[asset_class]
                        ),
                        return_pct=shares[asset_class],
                    )
                )
            session.add(snapshot)
            continue

        is_draft = week == _DRAFT
        snapshot = Snapshot(
            date=date,
            status=SnapshotStatus.DRAFT if is_draft else SnapshotStatus.FINAL,
            source=SnapshotSource.APP,
            finalized_at=None if is_draft else _finalized_at(date),
        )
        session.add(snapshot)
        session.flush()
        invested = Decimal(0)
        for key, spec in specs.items():
            cell = cell_of(key)
            if cell is None or (is_draft and not spec.active):
                continue
            origin = PriceOrigin.MANUAL
            if is_draft and spec.asset_class in SECURITY_CLASSES:
                # A draft starts as a copy of the last final week: quantities and prices carried.
                cell = series[key][week - 1]
                origin = PriceOrigin.CARRIED
            session.add(_item(spec, positions[key], cell, snapshot.id, rates, date, origin))
            if spec.asset_class in INVEST_CLASSES and not is_draft:
                invested += value_base_of(
                    _value_ccy(spec, cell),
                    require_rate(rates, spec.ccy, date, BASE),
                    spec.return_pct,
                )
        if not is_draft:
            invest_value.append(invested)
    session.flush()
    return invest_value


def _write_plan(
    session: Session, year: int, dates: list[dt.date], invest_value: list[Decimal]
) -> None:
    """A plan for `year` with monthly contributions. Months whose last final week is per asset
    class get the portfolio value typed in (like the spreadsheet import); newer months take it
    from the snapshots."""
    before = [value for date, value in zip(dates, invest_value, strict=False) if date.year < year]
    start = before[-1] if before else invest_value[0]
    plan = plans.upsert_params(
        session,
        year,
        PlanParams(
            start_value=_whole(start),
            annual_rate=Decimal("0.12"),
            tax_factor=Decimal("0.87"),
            monthly_contribution=Decimal(45000),
        ),
    )
    session.flush()
    last_final_of_month: dict[int, int] = {}
    for week, date in enumerate(dates[:FINAL_WEEKS]):
        if date.year == year:
            last_final_of_month[date.month] = week
    overrides = {3: Decimal(90000), 7: Decimal(20000), 12: Decimal(70000)}
    for month in range(1, 13):
        fact = None
        week = last_final_of_month.get(month)
        if week is not None and week < _FIRST_POSITION_WEEK:
            fact = _whole(invest_value[week])
        plans.upsert_month_inputs(
            plan, month, contribution=overrides.get(month), portfolio_fact=fact
        )
    session.flush()


def _write_interest(
    session: Session,
    rng: random.Random,
    today: dt.date,
    dates: list[dt.date],
    fx: dict[str, list[Decimal]],
) -> None:
    """Payouts over the last nine months in four of the default categories."""
    categories = {c.name: c for c in session.scalars(select(IncomeCategory))}

    def rate_on(ccy: str, date: dt.date) -> Decimal:
        weeks = [week for week, week_date in enumerate(dates) if week_date <= date]
        return fx[ccy][weeks[-1] if weeks else 0]

    def add(name: str, date: dt.date, amount: Decimal, ccy: str) -> None:
        if date > today:
            return
        rate = None if ccy == BASE else rate_on(ccy, date).quantize(Decimal("0.01"))
        session.add(
            InterestEntry(
                date=date,
                category_id=categories[name].id,
                amount=amount,
                ccy=ccy,
                rate=rate,
            )
        )

    for back in range(8, -1, -1):
        index = today.year * 12 + today.month - 1 - back
        year, month = index // 12, index % 12 + 1
        add("Coupons", dt.date(year, month, 15), Decimal(rng.randint(9, 16) * 1000), BASE)
        add("RUB deposit", dt.date(year, month, 10), Decimal(rng.randint(200, 280) * 100), BASE)
        add("CNY deposit", dt.date(year, month, 5), Decimal(rng.randint(300, 420)), "CNY")
        if month % 3 == 0:
            add("Dividends", dt.date(year, month, 20), Decimal(rng.randint(25, 60) * 1000), BASE)
    session.flush()


def seed_demo(session: Session, today: dt.date) -> None:
    """Writes the whole demo, sets mode `demo` and `demo_seeded_at`. The caller commits.

    Refuses (`Conflict`) unless the database is `fresh` and empty: it never writes into data that
    is in use.
    """
    state = lock_state(session)
    if state.data_mode != DataMode.FRESH or has_data(session):
        raise Conflict(f"Demo data not seeded: database is {state.data_mode}.")
    if checkin.base_currency(session) != BASE:
        raise RuntimeError(f"The demo needs {BASE} as the base currency")

    rng = random.Random(SEED)
    draft_date = last_saturday(today)
    dates = [draft_date - dt.timedelta(weeks=_DRAFT - week) for week in range(_WEEKS)]
    series = _simulate(rng)
    fx = _simulate_fx(rng)

    positions = _write_market(session, today)
    invest_value = _write_weeks(session, dates, fx, series, positions)
    _write_plan(session, today.year, dates, invest_value)
    _write_interest(session, rng, today, dates, fx)

    state.data_mode = DataMode.DEMO.value
    state.demo_seeded_at = dt.datetime.now(dt.UTC)
    session.flush()


def seed_if_fresh(session: Session, today: dt.date) -> bool:
    """Seeds only a `fresh` database that holds no data at all; True when it did. A `fresh` one
    that does hold data is switched to `own`, so it can never be seeded later. The caller commits
    (also after False, to release the lock)."""
    state = lock_state(session)
    if state.data_mode != DataMode.FRESH:
        return False
    if has_data(session):
        state.data_mode = DataMode.OWN.value
        session.flush()
        return False
    seed_demo(session, today)
    return True
