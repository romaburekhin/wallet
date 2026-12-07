"""Demo data command line: `python -m app.demo seed-if-fresh`.

Runs on every backend start (after the migrations). It seeds only a database whose mode is
`fresh` and that holds no snapshot and no position; anything else is left alone. It always exits
0, so a failure here never keeps the backend from starting (the seeding is one transaction: a
failure leaves the database as it was). `WALLET_DEMO_AUTOSEED=0` switches it off.
"""

import datetime as dt
import os
import sys
import traceback
from collections.abc import Sequence

from app.db import SessionLocal
from app.services import app_state, demo


def seed_if_fresh() -> str:
    """Seeds if allowed and returns the line to print."""
    if os.environ.get("WALLET_DEMO_AUTOSEED") == "0":
        return "Demo data not seeded: autoseed is off (WALLET_DEMO_AUTOSEED=0)."
    with SessionLocal() as session:
        try:
            seeded = demo.seed_if_fresh(session, dt.date.today())
            mode = app_state.get_state(session).data_mode
            session.commit()
        except Exception:
            session.rollback()
            traceback.print_exc()
            return "Demo data not seeded: an error occurred, see above."
    return "Demo data seeded." if seeded else f"Demo data not seeded: database is {mode}."


def main(argv: Sequence[str]) -> int:
    if list(argv) != ["seed-if-fresh"]:
        print("usage: python -m app.demo seed-if-fresh", file=sys.stderr)
        return 0
    print(seed_if_fresh())
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
