import json
from pathlib import Path

from app.main import app

CONTRACT = Path(__file__).resolve().parents[2] / "docs" / "openapi.json"


def test_committed_openapi_matches_code() -> None:
    """Fails when the API changed but docs/openapi.json was not regenerated (`make openapi`)."""
    assert json.loads(CONTRACT.read_text()) == json.loads(json.dumps(app.openapi()))
