"""Take bond dates from MOEX for every eligible bond: `python -m app.refresh_bond_dates`.

Prints counts only, never names or tickers.
"""

import sys

from app.db import SessionLocal
from app.providers.moex import MoexProvider
from app.providers.prices import BondDateProvider
from app.services import bond_dates


def main(provider: BondDateProvider | None = None) -> int:
    with SessionLocal() as session:
        counts = bond_dates.refresh_all(session, provider or MoexProvider())
    print(
        f"Bond dates: {counts.eligible} eligible, {counts.returned} returned by MOEX, "
        f"{counts.changed} changed, {counts.eligible - counts.returned} not returned "
        "(kept as stored)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
