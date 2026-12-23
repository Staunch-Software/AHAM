"""The same mobile number entered again: refused within the period the admin set (with the admin able to accept one),
otherwise saved and linked to the earlier entry."""
from app.services.duplicates import available_on
from tests.conftest import as_, entry_body, make_entry, upload_photo

PHONE = "9876500001"


def test_the_period_ends_on_the_same_day_number_or_the_months_last_day():
    from datetime import date
    assert available_on(date(2026, 10, 15), 30, "days") == date(2026, 11, 14)
    assert available_on(date(2026, 1, 31), 1, "months") == date(2026, 2, 28)
    assert available_on(date(2026, 12, 15), 2, "months") == date(2027, 2, 15)


def at(day: str) -> dict:
    return {"phone": PHONE, "submitted_at_device": f"{day}T10:00:00+05:30"}


async def setting(client, t, **values):
    r = await client.patch("/api/v1/settings", headers=await as_(client, t, "admin"), json=values)
    assert r.status_code == 200, r.text


async def detail(client, headers, entry_id):
    return (await client.get(f"/api/v1/entries/{entry_id}", headers=headers)).json()


async def test_off_by_default_every_repeat_is_saved_and_linked_to_the_earlier_entry(client, tenant_a):
    so1, so2, admin = [await as_(client, tenant_a, k) for k in ("so1", "so2", "admin")]
    first = await make_entry(client, so1, **at("2026-10-01"))
    second = await make_entry(client, so2, **at("2026-10-02"))
    d = await detail(client, admin, second["id"])
    assert d["is_repeat"] is True and d["repeat_of"]["entry_code"] == first["entry_code"]
    assert d["repeat_of"]["so_name"] == "So1" and d["repeat_of"]["status"]
    assert (await detail(client, admin, first["id"]))["repeat_of"] is None
    rows = (await client.get("/api/v1/entries", headers=admin, params={"repeat": "true"})).json()["items"]
    assert [r["id"] for r in rows] == [second["id"]]


async def test_only_the_admin_changes_the_setting(client, tenant_a):
    r = await client.patch("/api/v1/settings", headers=await as_(client, tenant_a, "bm1"),
                           json={"duplicate_mobile_block_enabled": True})
    assert r.status_code == 403


async def test_refused_within_the_period_then_accepted_after_it(client, tenant_a):
    await setting(client, tenant_a, duplicate_mobile_block_enabled=True, duplicate_mobile_block_period=1,
                  duplicate_mobile_block_unit="months")
    so1, so2 = await as_(client, tenant_a, "so1"), await as_(client, tenant_a, "so2")
    first = await make_entry(client, so1, **at("2026-09-01"))
    body = entry_body(**at("2026-09-30"))
    r = await client.post("/api/v1/entries", json=body, headers=so2)
    d = r.json()["detail"]
    assert r.status_code == 409 and d["code"] == "duplicate_mobile" and d["available_on"] == "2026-10-01"
    assert first["entry_code"] in d["message"] and "So1" in d["message"] and "01 Oct 2026" in d["message"]
    again = await client.post("/api/v1/entries", json=body, headers=so2)  # a retry: same answer, one record
    assert again.status_code == 409 and again.json()["detail"]["refused_id"] == d["refused_id"]
    assert len((await client.get("/api/v1/entries/refused", headers=so2)).json()["items"]) == 1
    assert (await client.get("/api/v1/entries/refused", headers=so1)).json()["items"] == []
    later = await make_entry(client, so2, **at("2026-10-01"))
    assert (await detail(client, so2, later["id"]))["repeat_of"]["entry_code"] == first["entry_code"]
    # the period starts again from the latest accepted entry
    r = await client.post("/api/v1/entries", json=entry_body(**at("2026-10-20")), headers=so1)
    assert r.status_code == 409 and r.json()["detail"]["available_on"] == "2026-11-01"


async def test_admin_accepts_or_rejects_a_refused_entry(client, tenant_a):
    await setting(client, tenant_a, duplicate_mobile_block_enabled=True, duplicate_mobile_block_period=30)
    so1, so2, admin = [await as_(client, tenant_a, k) for k in ("so1", "so2", "admin")]
    await make_entry(client, so1, **at("2026-10-01"))
    photo = await upload_photo(client, so2)
    body = entry_body(**at("2026-10-05"), photo_ids=[photo])
    other = entry_body(**at("2026-10-06"))
    ids = []
    for b in (body, other):
        r = await client.post("/api/v1/entries", json=b, headers=so2)
        ids.append(r.json()["detail"]["refused_id"])
    url = "/api/v1/duplicate-requests"
    assert (await client.get(url, headers=admin)).json()["total"] == 0  # nothing until the SO asks
    assert (await client.post(f"{url}/{ids[0]}/accept", headers=admin, json={})).status_code == 409
    for i in ids:
        r = await client.post(f"/api/v1/entries/refused/{i}/request", headers=so2, json={"note": "His brother"})
        assert r.status_code == 200, r.text
    listed = (await client.get(url, headers=admin)).json()
    assert listed["total"] == 2 and listed["items"][0]["existing"]["so_name"] == "So1"
    assert (await client.get(url, headers=so2)).status_code in (403, 404)
    r = await client.post(f"{url}/{ids[0]}/accept", headers=admin, json={})
    assert r.status_code == 200, r.text
    d = await detail(client, so2, r.json()["entry_id"])
    assert d["entry_date"] == "2026-10-05" and d["photo_count"] == 1 and len(d["photos"]) == 1 and d["repeat_of"]
    sent_again = await client.post("/api/v1/entries", json=body, headers=so2)  # the phone's retry finds the entry
    assert sent_again.status_code == 201 and sent_again.json()["id"] == d["id"]
    r = await client.post(f"{url}/{ids[1]}/reject", headers=admin, json={"note": "Same person"})
    assert r.status_code == 200
    r = await client.post("/api/v1/entries", json=other, headers=so2)
    assert r.status_code == 409 and "Same person" in r.json()["detail"]["message"]


async def test_editing_to_a_blocked_number_is_refused(client, tenant_a):
    await setting(client, tenant_a, duplicate_mobile_block_enabled=True)
    so1 = await as_(client, tenant_a, "so1")
    await make_entry(client, so1, **at("2026-10-01"))
    mine = await make_entry(client, so1, phone="9876500002", submitted_at_device="2026-10-02T10:00:00+05:30")
    edit = {"category": "lead", "person_name": "Ravi", "phone": PHONE, "description": "Corrected"}
    r = await client.patch(f"/api/v1/entries/{mine['id']}", headers=so1, json=edit)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "duplicate_mobile", r.text


async def test_a_number_with_a_tcs_id_is_refused_even_with_the_block_off(client, tenant_a):
    so1 = await as_(client, tenant_a, "so1")
    first = await make_entry(client, so1, **at("2026-10-01"))
    csv = f"TCS ID,Customer contact,Login date,Product,Final status\nTCS0001,{PHONE},05-10-2026,Home Loan,Logged in\n"
    r = await client.post("/api/v1/imports/login-register", headers=await as_(client, tenant_a, "mis"),
                          files={"file": ("register.csv", csv.encode(), "text/csv")})
    assert r.status_code == 200, r.text
    r = await client.get("/api/v1/entries/check-phone", headers=so1, params={"phone": PHONE})
    found = r.json()["duplicate"]
    assert found["blocked"] and found["available_on"] is None
    assert "TCS ID TCS0001" in found["message"] and first["entry_code"] in found["message"]
    r = await client.post("/api/v1/entries", json=entry_body(**at("2026-10-07")), headers=so1)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "duplicate_mobile", r.text
