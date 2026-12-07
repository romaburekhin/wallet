"""Interest entries and income categories over HTTP (made-up data)."""

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def _category_id(name: str) -> int:
    return next(c["id"] for c in client.get("/api/income-categories").json() if c["name"] == name)


def _body(**changes) -> dict:
    return {
        "date": "2025-04-10",
        "category_id": _category_id("Coupons"),
        "amount": "100",
        "ccy": "RUB",
        "rate": None,
        "note": None,
    } | changes


def test_categories_list_and_create() -> None:
    listed = client.get("/api/income-categories")
    assert listed.status_code == 200
    names = [c["name"] for c in listed.json()]
    assert names == ["CNY deposit", "Coupons", "Dividends", "Imported", "RUB deposit"]
    assert listed.json()[0]["default_ccy"] == "CNY" and listed.json()[0]["entry_count"] == 0

    created = client.post("/api/income-categories", json={"name": " Rent ", "default_ccy": "RUB"})
    assert created.status_code == 201
    assert created.json()["name"] == "Rent" and created.json()["entry_count"] == 0

    dup = client.post("/api/income-categories", json={"name": "COUPONS", "default_ccy": "RUB"})
    assert dup.status_code == 409 and "Coupons" in dup.json()["detail"]
    assert (
        client.post("/api/income-categories", json={"name": "X", "default_ccy": "ZZZ"}).status_code
        == 422
    )
    assert (
        client.post("/api/income-categories", json={"name": "  ", "default_ccy": "RUB"}).status_code
        == 422
    )


def test_entry_crud_round_trip() -> None:
    created = client.post(
        "/api/interest-entries",
        json=_body(
            category_id=_category_id("CNY deposit"), amount="10", ccy="CNY", rate="11.5", note="n"
        ),
    )
    assert created.status_code == 201
    entry = created.json()
    assert entry["value_base"] == "115.0000" and entry["amount"] == "10.0000"
    assert entry["rate"] == "11.50000000" and entry["category_name"] == "CNY deposit"

    listed = client.get("/api/interest-entries", params={"year": 2025, "month": 4}).json()
    assert listed == [entry]
    assert client.get("/api/interest-entries", params={"year": 2025, "month": 5}).json() == []

    updated = client.put(f"/api/interest-entries/{entry['id']}", json=_body(amount="5"))
    assert updated.status_code == 200
    assert updated.json()["value_base"] == "5.0000" and updated.json()["rate"] is None

    assert client.delete(f"/api/interest-entries/{entry['id']}").status_code == 204
    assert client.delete(f"/api/interest-entries/{entry['id']}").status_code == 404
    assert client.put(f"/api/interest-entries/{entry['id']}", json=_body()).status_code == 404


def test_entry_validation_codes() -> None:
    assert client.post("/api/interest-entries", json=_body(ccy="CNY")).status_code == 422
    assert client.post("/api/interest-entries", json=_body(rate="2")).status_code == 422
    assert client.post("/api/interest-entries", json=_body(ccy="CNY", rate="0")).status_code == 422
    assert client.post("/api/interest-entries", json=_body(ccy="CNY", rate="-1")).status_code == 422
    assert client.post("/api/interest-entries", json=_body(category_id=999_999)).status_code == 422
    assert client.post("/api/interest-entries", json=_body(ccy="ZZZ", rate="2")).status_code == 422
    assert client.get("/api/interest-entries", params={"year": 2025}).json() == []


def test_suggested_rate_endpoint() -> None:
    cny = _category_id("CNY deposit")
    params = {"ccy": "CNY", "date": "2025-05-01"}
    assert client.get("/api/interest-entries/suggested-rate", params=params).status_code == 404
    client.post(
        "/api/interest-entries",
        json=_body(category_id=cny, ccy="CNY", rate="11.0", date="2025-03-10"),
    )
    got = client.get("/api/interest-entries/suggested-rate", params=params)
    assert got.status_code == 200
    assert got.json() == {"rate": "11.00000000", "source": "entry"}
    base = client.get(
        "/api/interest-entries/suggested-rate", params={"ccy": "RUB", "date": "2025-05-01"}
    )
    assert base.status_code == 422


def test_interest_summary_works_without_a_plan() -> None:
    assert client.get("/api/plans/2025").status_code == 404
    empty = client.get("/api/plans/2025/interest-summary")
    assert empty.status_code == 200
    assert empty.json() == {
        "year": 2025,
        "rows": [],
        "month_totals": [None] * 12,
        "total": "0.0000",
    }
    client.post("/api/interest-entries", json=_body())
    body = client.get("/api/plans/2025/interest-summary").json()
    assert body["rows"][0]["category_name"] == "Coupons"
    assert body["rows"][0]["months"][3] == "100.0000" and body["rows"][0]["months"][0] is None
    assert body["total"] == "100.0000"


def test_month_fact_is_sum_of_entries() -> None:
    plan = {
        "start_value": "1000000.0000",
        "annual_rate": "0.120000",
        "tax_factor": "1.000000",
        "monthly_contribution": "0.0000",
    }
    client.put("/api/plans/2025", json=plan)
    client.post(
        "/api/interest-entries", json=_body(date="2025-03-31", amount="1000")
    )  # the March fact
    client.post("/api/interest-entries", json=_body(amount="100"))
    cny = _category_id("CNY deposit")
    client.post(
        "/api/interest-entries",
        json=_body(category_id=cny, amount="10", ccy="CNY", rate="11.5", date="2025-04-20"),
    )
    body = client.get("/api/plans/2025/plan-vs-actual").json()
    april = body["months"][3]
    assert april["interest_fact"] == "215.0000"
    assert april["plan_interest"] == "10303.0100"  # 1,000,000 * 1.01^3 * 1%
    assert april["interest_diff"] == "-10088.0100"
    assert body["months"][2]["interest_fact"] == "1000.0000"
    assert body["months"][4]["interest_fact"] is None and body["months"][4]["interest_diff"] is None
    assert body["total_interest_fact"] == "1215.0000"
    # Yield of April: 215 over the March end value (no portfolio fact: null), not a guess.
    assert april["annualized_yield"] is None


def test_last_entry_deleted_month_is_null() -> None:
    plan = {
        "start_value": "1000000.0000",
        "annual_rate": "0.120000",
        "tax_factor": "1.000000",
        "monthly_contribution": "0.0000",
    }
    client.put("/api/plans/2025", json=plan)
    client.put("/api/plans/2025/months/3", json={"portfolio_fact": "1000000"})
    client.put("/api/plans/2025/months/4", json={"contribution": "7"})
    entry = client.post("/api/interest-entries", json=_body()).json()
    with_entry = client.get("/api/plans/2025/plan-vs-actual").json()
    assert with_entry["months"][3]["interest_fact"] == "100.0000"
    assert with_entry["months"][3]["annualized_yield"] == "0.001200"  # 100 / 1000000 * 12

    client.delete(f"/api/interest-entries/{entry['id']}")
    after = client.get("/api/plans/2025/plan-vs-actual").json()
    april = after["months"][3]
    assert april["interest_fact"] is None
    assert april["interest_diff"] is None and april["annualized_yield"] is None
    assert after["total_interest_fact"] == "0.0000"
    # The month's other inputs are untouched.
    assert april["contribution"] == "7.0000" and april["contribution_overridden"] is True
    assert after["months"][2]["portfolio_fact"] == "1000000.0000"
