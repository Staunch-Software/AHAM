"""One Sales Officer's progress page: its counts, and who may open it."""
from tests.conftest import as_, make_entry

API = "/api/v1"
DAY = {"date_from": "2026-10-14", "date_to": "2026-10-15"}


async def test_progress_of_one_officer(client, tenant_a, tenant_b):
    so = await as_(client, tenant_a, "so1")
    await make_entry(client, so, phone="9876500001")
    await make_entry(client, so, phone="9876500002")
    so_id = (await client.get(f"{API}/auth/me", headers=so)).json()["id"]
    url = f"{API}/team/{so_id}/progress"

    r = await client.get(url, headers=await as_(client, tenant_a, "bm1"), params=DAY)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["officer"]["emp_code"] == tenant_a["so1_code"]
    assert data["totals"]["entries"] == 2 == len(data["entries"])
    assert [d["day"] for d in data["days"]] == ["2026-10-15", "2026-10-14"]
    assert data["days"][0]["entries"] == 2 and data["days"][0]["first_entry_at"]
    assert data["recording"]["missing"] == 2

    # not for the officer, nor for another company
    assert (await client.get(url, headers=so, params=DAY)).status_code == 403
    assert (await client.get(url, headers=await as_(client, tenant_b, "admin"), params=DAY)).status_code == 404
    too_long = {"date_from": "2026-08-01", "date_to": "2026-10-15"}
    assert (await client.get(url, headers=await as_(client, tenant_a, "bm1"), params=too_long)).status_code == 422
