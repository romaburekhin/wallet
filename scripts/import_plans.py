"""Import the yearly plans (2026 `Invest portfolio`, `2027`) from the legacy Wallet Excel.

Run from `backend/`:
    uv run python ../scripts/import_plans.py <path-to-xlsx> [--dry-run]

Idempotent (an upsert). Run it after `import_excel.py`: the monthly portfolio values are only
imported for months the app cannot compute from its own snapshots.

WARNING: a re-import overwrites the plan parameters and the contribution overrides with the
sheet's values, and replaces each month's "Imported" interest entry with column H (a month that has
payouts entered in the app is kept as it is and listed). Use --dry-run first: it lists the stored
values that would change.
"""

import argparse
import sys
from pathlib import Path

# The backend package is not installed; make `app` importable regardless of the cwd.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from pydantic import ValidationError  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.importers.excel import ImportFailed  # noqa: E402
from app.importers.plans import import_plans, render_summary  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("xlsx", type=Path, help="path to Wallet.xlsx")
    parser.add_argument(
        "--dry-run", action="store_true", help="do everything, print the summary, write nothing"
    )
    args = parser.parse_args()
    if not args.xlsx.is_file():
        print(f"File not found: {args.xlsx}", file=sys.stderr)
        return 2

    with SessionLocal() as session:
        try:
            result = import_plans(session, args.xlsx, dry_run=args.dry_run)
        except ImportFailed as error:
            print(f"Import failed: {error}", file=sys.stderr)
            return 1
        except ValidationError as error:
            problems = "; ".join(
                f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in error.errors()
            )
            print(f"Import failed: the sheet holds an invalid plan value ({problems})", file=sys.stderr)
            return 1
    print(render_summary(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
