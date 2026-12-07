from typing import Annotated

from fastapi import APIRouter, Body, Path, status

from app.api.deps import FxProviderDep, PriceProvidersDep
from app.db import SessionDep
from app.schemas.snapshot import (
    PriceRefreshRequest,
    PriceRefreshResult,
    SnapshotCreate,
    SnapshotDetail,
    SnapshotItemInput,
    SnapshotReopen,
    SnapshotSummary,
    SnapshotUpdate,
)
from app.services import checkin, prices, snapshot_views

router = APIRouter(prefix="/snapshots", tags=["snapshots"])

SnapshotId = Annotated[int, Path(ge=1)]
PositionId = Annotated[int, Path(ge=1)]


@router.get("")
def list_snapshots(session: SessionDep) -> list[SnapshotSummary]:
    """All snapshots, newest first, with computed totals."""
    return snapshot_views.list_summaries(session)


@router.get("/{snapshot_id}")
def get_snapshot(session: SessionDep, snapshot_id: SnapshotId) -> SnapshotDetail:
    return snapshot_views.get_detail(session, snapshot_id)


# --- Phase 2: weekly check-in ---


@router.post("", status_code=status.HTTP_201_CREATED)
def create_snapshot(
    session: SessionDep, provider: FxProviderDep, payload: SnapshotCreate
) -> SnapshotDetail:
    """Start a check-in: a draft copied from the latest final snapshot.

    Every active position gets an item (positions missing from the previous snapshot start
    at zero). FX rates for the new date: rates already stored for that date are kept; missing
    ones are fetched from the Central Bank of Russia (source cbr); if the CBR is unreachable
    or lacks a currency, the latest known rate is copied (source manual). Creating a week
    never fails because the network is down.
    409 if a snapshot for that date exists, if another draft exists (at most one draft at a
    time), or if the date is not after the latest final snapshot.
    """
    snapshot = checkin.create_draft(session, payload, provider)
    return snapshot_views.get_detail(session, snapshot.id)


@router.patch("/{snapshot_id}")
def update_snapshot(
    session: SessionDep, provider: FxProviderDep, snapshot_id: SnapshotId, payload: SnapshotUpdate
) -> SnapshotDetail:
    """Change a check-in draft's date or note.

    A new date gets FX rates the same way create does (rates already stored for that date
    are kept; missing ones come from the CBR, else the latest known rate is copied), and
    every row is revalued at the new date's rates. Rates stored for the old date stay.
    409 if the snapshot is final or a reopened week, if another snapshot has that date, or
    if the date is not after the latest final snapshot.
    """
    checkin.update_draft(session, snapshot_id, payload, provider)
    return snapshot_views.get_detail(session, snapshot_id)


@router.delete("/{snapshot_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_snapshot(session: SessionDep, snapshot_id: SnapshotId) -> None:
    """Discard a draft or delete a final snapshot.

    A new week's draft is deleted. A reopened final snapshot is restored to how it was when
    it was last finalized (the edit is cancelled and logged; the week stays). A final snapshot
    is deleted for good, with its rows and its revision log; FX rates for the date stay.
    """
    checkin.discard_draft(session, snapshot_id)


@router.put("/{snapshot_id}/items")
def upsert_snapshot_items(
    session: SessionDep,
    snapshot_id: SnapshotId,
    items: Annotated[list[SnapshotItemInput], Body(min_length=1)],
) -> SnapshotDetail:
    """Bulk upsert of check-in rows, keyed by position_id. Drafts only (409 otherwise).

    422 if a row has the wrong fields for its class (see SnapshotItemInput), if a liability
    value is positive, or if there is no FX rate for the item currency on the snapshot date.
    """
    checkin.upsert_items(session, snapshot_id, items)
    return snapshot_views.get_detail(session, snapshot_id)


@router.delete("/{snapshot_id}/items/{position_id}")
def delete_snapshot_item(
    session: SessionDep, snapshot_id: SnapshotId, position_id: PositionId
) -> SnapshotDetail:
    """Remove a position from a draft (e.g. sold). Drafts only (409 otherwise)."""
    checkin.delete_item(session, snapshot_id, position_id)
    return snapshot_views.get_detail(session, snapshot_id)


@router.post("/{snapshot_id}/finalize")
def finalize_snapshot(session: SessionDep, snapshot_id: SnapshotId) -> SnapshotDetail:
    """Draft -> final. Issues are warnings and don't block. 409 if not a draft."""
    checkin.finalize(session, snapshot_id)
    return snapshot_views.get_detail(session, snapshot_id)


@router.post("/{snapshot_id}/reopen")
def reopen_snapshot(
    session: SessionDep, snapshot_id: SnapshotId, payload: SnapshotReopen
) -> SnapshotDetail:
    """Final -> draft, logging the reason and the items before the edit (snapshot_revisions).

    409 if it is not final, if another draft exists, or if it is a per-asset-class legacy
    snapshot (no positions to edit).
    """
    checkin.reopen(session, snapshot_id, payload.reason)
    return snapshot_views.get_detail(session, snapshot_id)


# --- Phase 5: auto prices ---


@router.post("/{snapshot_id}/prices/refresh")
def refresh_snapshot_prices(
    session: SessionDep,
    providers: PriceProvidersDep,
    snapshot_id: SnapshotId,
    payload: Annotated[PriceRefreshRequest | None, Body()] = None,
) -> PriceRefreshResult:
    """Fetch prices for the draft's date and write them to its priced rows. Rows typed by hand
    (price_origin manual) and instruments without a source are skipped unless listed in
    position_ids. Per-row results in `rows`; one source failing never fails the request.
    404 unknown snapshot, 409 not a draft."""
    rows = prices.refresh_prices(
        session, snapshot_id, providers, payload.position_ids if payload else None
    )
    return PriceRefreshResult(snapshot=snapshot_views.get_detail(session, snapshot_id), rows=rows)
