"""Shared column types: Postgres enums mirror `app.schemas.enums` (values, not member names)."""

from enum import StrEnum

from sqlalchemy import Enum

from app.schemas.enums import (
    AssetClass,
    FxSource,
    PriceOrigin,
    PriceSource,
    SnapshotSource,
    SnapshotStatus,
)


def _pg_enum(enum_cls: type[StrEnum], name: str) -> Enum:
    return Enum(
        enum_cls,
        name=name,
        values_callable=lambda members: [member.value for member in members],
        validate_strings=True,
    )


def asset_class_enum() -> Enum:
    return _pg_enum(AssetClass, "asset_class")


def price_source_enum() -> Enum:
    return _pg_enum(PriceSource, "price_source")


def price_origin_enum() -> Enum:
    return _pg_enum(PriceOrigin, "price_origin")


def fx_source_enum() -> Enum:
    return _pg_enum(FxSource, "fx_source")


def snapshot_status_enum() -> Enum:
    return _pg_enum(SnapshotStatus, "snapshot_status")


def snapshot_source_enum() -> Enum:
    return _pg_enum(SnapshotSource, "snapshot_source")
