"""Propose (and optionally write) price sources for the active instruments.

Run from `backend/`:
    uv run python ../scripts/map_price_sources.py          # dry run: prints the proposal
    uv run python ../scripts/map_price_sources.py --apply  # writes all changes in one transaction

Asks MOEX and CoinGecko over the network (tickers, ISINs and coin ids only). Back up first.
"""

import argparse
import sys
from pathlib import Path

# The backend package is not installed; make `app` importable regardless of the cwd.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

import httpx  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.providers.coingecko import list_coin_ids  # noqa: E402
from app.providers.moex import find_security, moex_client  # noqa: E402
from app.providers.prices import PriceProviderUnavailable  # noqa: E402
from app.services.price_mapping import (  # noqa: E402
    Lookups,
    apply_mappings,
    propose_mappings,
    render_report,
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="write the changes (default: dry run)")
    args = parser.parse_args()
    with httpx.Client() as client, moex_client() as moex_http, SessionLocal() as session:
        lookups = Lookups(
            coin_ids=lambda: list_coin_ids(client),
            moex=lambda query: find_security(query, moex_http),
        )
        try:
            proposals = propose_mappings(session, lookups)
        except PriceProviderUnavailable as error:
            print(f"Lookup failed, nothing written: {error}", file=sys.stderr)
            return 1
        print(render_report(proposals))
        if not args.apply:
            print("\nDry run: nothing written. Re-run with --apply to write.")
            return 0
        written = apply_mappings(session, proposals)
        print(f"\nApplied: {written} instrument(s) changed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
