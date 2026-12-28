from enum import StrEnum


class AssetClass(StrEnum):
    BANK_CASH = "bank_cash"
    CASH = "cash"
    DEPOSIT = "deposit"
    RECEIVABLE = "receivable"
    LIABILITY = "liability"
    SHARE = "share"
    BOND = "bond"
    FUND = "fund"
    CRYPTO = "crypto"


class PriceSource(StrEnum):
    MOEX = "moex"
    COINGECKO = "coingecko"
    YAHOO = "yahoo"
    """US shares: exchange close (NYSE/NASDAQ) from Yahoo Finance (phase 5)."""
    MANUAL = "manual"


class BondDateKind(StrEnum):
    """What happens to a bond on its next key date."""

    MATURITY = "maturity"
    PUT = "put"
    """The holder may sell the bond back to the issuer."""
    CALL = "call"
    """The issuer may redeem the bond early."""


class PriceOrigin(StrEnum):
    """Where a check-in row's price came from (phase 5)."""

    CARRIED = "carried"
    """Copied from the previous week when the draft was created."""
    MANUAL = "manual"
    """Typed by hand in this week (the price changed in an upsert). A refresh never overwrites it
    unless the row is listed explicitly ("use auto price")."""
    MOEX = "moex"
    COINGECKO = "coingecko"
    YAHOO = "yahoo"
    FACE_VALUE = "face_value"
    """A MOEX-listed bond with no trade in the window, valued at its MOEX face value."""


class PriceRefreshStatus(StrEnum):
    UPDATED = "updated"
    UNCHANGED = "unchanged"
    """A quote was found and equals the stored price."""
    SKIPPED_MANUAL = "skipped_manual"
    NO_SOURCE = "no_source"
    """The instrument's price_source is manual."""
    FAILED = "failed"
    """The source had no usable quote, was down, or the currency did not match; the row keeps its
    price and `message` says why."""


class FxSource(StrEnum):
    CBR = "cbr"
    MANUAL = "manual"
    LEGACY_IMPORT = "legacy_import"


class SnapshotStatus(StrEnum):
    DRAFT = "draft"
    FINAL = "final"


class SnapshotSource(StrEnum):
    APP = "app"
    LEGACY_IMPORT = "legacy_import"


class SnapshotIssueCode(StrEnum):
    NEGATIVE_BALANCE = "negative_balance"
    """A non-liability item is below zero (e.g. an overdrawn card)."""
    LARGE_CHANGE = "large_change"
    """Value moved a lot vs the previous final snapshot. A hint, not a problem (usually a deposit
    or a withdrawal): the UI highlights the row and does not list it under Issues."""
    MISSING_POSITION = "missing_position"
    """An active position has no item in this draft."""
    ARCHIVED_POSITION = "archived_position"
    """An item belongs to a position that is archived."""


class FactSource(StrEnum):
    """Where a month's actual portfolio value in plan vs actual comes from."""

    MANUAL = "manual"
    SNAPSHOT = "snapshot"


class SuggestedRateSource(StrEnum):
    """Where the prefilled bank rate of a new foreign interest entry comes from."""

    ENTRY = "entry"
    """An earlier interest entry in that currency (the bank rate Roma typed last time)."""
    FX_RATE = "fx_rate"
    """The stored FX rate (CBR or typed in a check-in) for that currency."""


class DataMode(StrEnum):
    """What the database holds (phase 7). Only a `fresh` database is ever seeded with demo data,
    and only a `demo` one can be wiped from the interface."""

    FRESH = "fresh"
    """Never used: empty and never seeded."""
    DEMO = "demo"
    """Holds the generated demo data."""
    OWN = "own"
    """The user's own data (also an empty database after the demo was removed)."""
