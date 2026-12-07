from fastapi import APIRouter, status

from app.db import SessionDep
from app.schemas.interest import InterestSummary
from app.schemas.plan import Month, PlanMonthUpdate, PlanParams, PlanRead, PlanVsActual, Year
from app.services import interest, plans

router = APIRouter(prefix="/plans", tags=["plans"])


@router.get("")
def list_plans(session: SessionDep) -> list[PlanRead]:
    """All plans, oldest year first."""
    return plans.list_plans(session)


@router.get("/{year}")
def get_plan(year: Year, session: SessionDep) -> PlanRead:
    """404 when there is no plan for that year."""
    return plans.get_plan(session, year)


@router.put("/{year}")
def put_plan(year: Year, body: PlanParams, session: SessionDep) -> PlanRead:
    """Create the year's plan or replace its parameters; month inputs are kept."""
    return plans.put_plan(session, year, body)


@router.delete("/{year}", status_code=status.HTTP_204_NO_CONTENT)
def delete_plan(year: Year, session: SessionDep) -> None:
    """Delete the plan and its month inputs. 404 when there is none."""
    plans.delete_plan(session, year)


@router.put("/{year}/months/{month}")
def put_plan_month(
    year: Year, month: Month, body: PlanMonthUpdate, session: SessionDep
) -> PlanVsActual:
    """Replace one month's inputs; returns the recomputed year (one month moves all later ones)."""
    return plans.put_month(session, year, month, body)


@router.get("/{year}/plan-vs-actual")
def get_plan_vs_actual(year: Year, session: SessionDep) -> PlanVsActual:
    """The 12 months of the planned path with the actual values. 404 when there is no plan."""
    return plans.plan_vs_actual(session, year)


@router.get("/{year}/interest-summary")
def get_interest_summary(year: Year, session: SessionDep) -> InterestSummary:
    """Interest received by category and month. Works without a plan for that year."""
    return interest.interest_summary(session, year)
