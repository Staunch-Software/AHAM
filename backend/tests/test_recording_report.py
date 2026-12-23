"""The manager's recording report: what counts as missing, poor or failed, the phone's state, and who sees whom."""
import uuid

from sqlalchemy import update

from app.core.db import SessionLocal
from app.models import Recording
from tests.conftest import as_, make_entry
from tests.test_recordings import API, consent, enable, init_body, no_google_setup, upload  # noqa: F401

DEVICE = {"mic": True, "location": True, "gps": True, "notifications": True, "battery_saver": False,
          "unrestricted": True, "app_version": "1.12.0"}
DAY = {"date_from": "2026-10-15", "date_to": "2026-10-15"}


async def report(client, h, **params):
    r = await client.get(f"{API}/compliance/recordings", headers=h, params={**DAY, **params})
    assert r.status_code == 200, r.text
    return r.json()


async def test_counts_missing_declined_poor_and_failed(client, tenant_a):
    await enable(client, tenant_a)
    so = await as_(client, tenant_a, "so1")
    drafts = [uuid.uuid4().hex for _ in range(4)]
    good = await upload(client, so, drafts[0], voice_quality="good")
    low = await upload(client, so, drafts[1], voice_quality="low")
    await consent(client, so, drafts[2], "declined")
    for i, d in enumerate(drafts):
        await make_entry(client, so, client_entry_id=d, phone=f"98765432{i:02d}")
    async with SessionLocal() as s:
        await s.execute(update(Recording).where(Recording.id == uuid.UUID(good["recording_id"])).values(status="ready"))
        await s.execute(update(Recording).where(Recording.id == uuid.UUID(low["recording_id"])).values(status="failed"))
        await s.commit()

    data = await report(client, await as_(client, tenant_a, "bm1"))
    [row] = data["items"]
    assert {k: row[k] for k in ("entries", "recorded", "declined", "missing", "poor", "failed")} == {
        "entries": 4, "recorded": 2, "declined": 1, "missing": 1, "poor": 1, "failed": 1}
    assert row["phone_reported_at"] is None and row["phone_problems"] == []


async def test_phone_state_and_scope(client, tenant_a, tenant_b):
    so = await as_(client, tenant_a, "so1")
    body = {**DEVICE, "mic": False, "location": False, "gps": False}
    assert (await client.post(f"{API}/me/device-status", headers=so, json=body)).status_code == 204
    bm = await as_(client, tenant_a, "bm1")
    data = await report(client, bm, state="attention")
    assert data["items"][0]["phone_problems"] == ["Microphone not allowed", "Location not allowed"]
    # fixed on the phone: the latest report replaces the old one
    assert (await client.post(f"{API}/me/device-status", headers=so, json=DEVICE)).status_code == 204
    assert (await report(client, bm, state="attention"))["items"] == []
    # a branch manager sees only the branch; another company sees none of it
    assert [r["emp_code"] for r in (await report(client, bm))["items"]] == [tenant_a["so1_code"]]
    other = await report(client, await as_(client, tenant_b, "admin"))
    assert tenant_a["so1_code"] not in [r["emp_code"] for r in other["items"]]
    assert (await client.get(f"{API}/compliance/recordings", headers=so)).status_code == 403
