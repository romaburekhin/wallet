from fastapi import APIRouter

from app.db import SessionDep
from app.schemas.history import AssetClassHistoryPoint, InvestAssetHistory, InvestPortfolioPoint
from app.services import history

router = APIRouter(prefix="/history", tags=["history"])


@router.get("/by-asset-class")
def history_by_asset_class(session: SessionDep) -> list[AssetClassHistoryPoint]:
    """Final snapshots only, oldest first, for the per-class dynamics chart."""
    return history.by_asset_class(session)


@router.get("/invest-portfolio")
def history_invest_portfolio(session: SessionDep) -> list[InvestPortfolioPoint]:
    """The investment portfolio over time, oldest first: weekly check-ins plus manual monthly
    facts for the months before the app."""
    return history.invest_portfolio(session)


@router.get("/invest-by-asset")
def history_invest_by_asset(session: SessionDep) -> InvestAssetHistory:
    """The investment portfolio per asset for every position-level final week, oldest first."""
    return history.invest_by_asset(session)
