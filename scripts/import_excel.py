"""Import the legacy Wallet Excel into the database.

Run from `backend/`:
    uv run python ../scripts/import_excel.py <path-to-xlsx> [--reset]

Writes a data-quality report to `import-report.md` next to the Excel (the `data/` folder is
git-ignored: the report contains real numbers).
"""

import argparse
import sys
from pathlib import Path

# The backend package is not installed; make `app` importable regardless of the cwd.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.db import SessionLocal  # noqa: E402
from app.importers.excel import (  # noqa: E402
    DatabaseNotEmpty,
    ImportFailed,
    ResetRefused,
    import_workbook,
    render_failure_report,
    render_report,
)
from app.services.fx import MissingFxRate  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("xlsx", type=Path, help="path to Wallet.xlsx")
    parser.add_argument(
        "--reset", action="store_true", help="wipe previously imported data before importing"
    )
    args = parser.parse_args()
    if not args.xlsx.is_file():
        print(f"File not found: {args.xlsx}", file=sys.stderr)
        return 2

    report_path = args.xlsx.resolve().parent / "import-report.md"
    with SessionLocal() as session:
        try:
            result = import_workbook(session, args.xlsx, reset=args.reset)
        except (ImportFailed, MissingFxRate) as error:
            if isinstance(error, DatabaseNotEmpty | ResetRefused):
                # A refusal analysed nothing: keep the report of the last real import.
                print(f"Refusing to import: {error}", file=sys.stderr)
                return 1
            # Write the report even on failure: it lists the anomalies found so far.
            report_path.write_text(render_failure_report(error, args.xlsx.name), encoding="utf-8")
            print(f"Import failed: {error}\nReport: {report_path}", file=sys.stderr)
            return 1

    report_path.write_text(render_report(result, args.xlsx.name), encoding="utf-8")
    warnings = sum(a.severity == "warning" for a in result.anomalies)
    print(
        f"Imported {result.legacy_snapshots} legacy snapshots, 1 position-level snapshot "
        f"({result.snapshot_date}), {result.positions} positions, {result.instruments} "
        f"instruments, {result.fx_rates} FX rates."
    )
    print(f"{warnings} warning(s), see {report_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
