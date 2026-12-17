"""The Document Viewer's entry documents: its branch's entries, and only customer basics, photos and documents."""
import io

import pytest

from tests.test_calling_flow import Flow, clock  # noqa: F401


@pytest.mark.asyncio
async def test_document_viewer_lists_only_its_branch_entries(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    mine = await f.entry("so1", day="2026-10-20")
    other = await f.entry("so2", day="2026-10-20", phone="9876543211")
    h = await f("dv1")

    r = await client.get("/api/v1/entry-documents", headers=h)
    assert r.status_code == 200, r.text
    codes = {i["entry_code"] for i in r.json()["items"]}
    assert mine["entry_code"] in codes
    assert other["entry_code"] not in codes

    assert (await client.get(f"/api/v1/entry-documents/{mine['id']}", headers=h)).status_code == 200
    assert (await client.get(f"/api/v1/entry-documents/{other['id']}", headers=h)).status_code == 404


@pytest.mark.asyncio
async def test_detail_has_customer_basics_and_documents_only(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    e = await f.entry("so1", day="2026-10-20")
    eid = e["id"]
    files = {"file": ("aadhaar.pdf", io.BytesIO(b"%PDF-1.4 test"), "application/pdf")}
    up = await client.post(f"/api/v1/entries/{eid}/documents", headers=await f("bm1"), files=files,
                           data={"category": "kyc", "sub_type": "Aadhaar Card"})
    assert up.status_code == 201, up.text

    r = await client.get(f"/api/v1/entry-documents/{eid}", headers=await f("dv1"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"entry", "photos"}
    assert set(body["entry"]) == {"id", "entry_code", "entry_date", "category_label", "cp_subtype_label",
                                  "person_name", "phone", "purpose", "description", "branch_name", "so_name"}
    assert body["photos"] == []

    docs = await client.get(f"/api/v1/entries/{eid}/documents", headers=await f("dv1"))
    assert docs.status_code == 200, docs.text
    assert [d["file_name"] for d in docs.json()] == ["aadhaar.pdf"]


@pytest.mark.asyncio
async def test_document_viewer_cannot_reach_entries_or_upload(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    e = await f.entry("so1", day="2026-10-20")
    h = await f("dv1")

    assert (await client.get("/api/v1/entries", headers=h)).status_code == 403
    assert (await client.get(f"/api/v1/entries/{e['id']}", headers=h)).status_code == 403
    files = {"file": ("x.pdf", io.BytesIO(b"%PDF-1.4 x"), "application/pdf")}
    up = await client.post(f"/api/v1/entries/{e['id']}/documents", headers=h, files=files, data={"category": "kyc"})
    assert up.status_code == 403, up.text


@pytest.mark.asyncio
async def test_document_group_and_others_name_are_checked(client, tenant_a, clock):
    """Five groups (Others replaced "Certificate / Other", key unchanged); the name typed for Others is the type, up to
    100 characters; anything else is a 422 that says what to fix, never a server error (scan finding 57)."""
    f = Flow(client, tenant_a)
    e = await f.entry("so1", day="2026-10-20")
    h = await f("bm1")
    url = f"/api/v1/entries/{e['id']}/documents"

    def pdf():
        return {"file": ("doc.pdf", io.BytesIO(b"%PDF-1.4 test"), "application/pdf")}

    ok = await client.post(url, headers=h, files=pdf(), data={"category": "other", "sub_type": "  Ration   card "})
    assert ok.status_code == 201, ok.text
    assert (ok.json()["category"], ok.json()["sub_type"]) == ("other", "Ration card")

    bad = await client.post(url, headers=h, files=pdf(), data={"category": "certificate"})
    assert bad.status_code == 422 and "Unknown document group" in bad.json()["detail"]
    long = await client.post(url, headers=h, files=pdf(), data={"category": "kyc", "sub_type": "x" * 101})
    assert long.status_code == 422 and "up to 100 characters" in long.json()["detail"]
    raw = await client.post(f"{url}/raw", headers=h, content=b"%PDF-1.4 raw",
                            params={"category": "KYC", "sub_type": "x" * 100, "file_name": "a.pdf"})
    assert raw.status_code == 201, raw.text
    assert raw.json()["category"] == "kyc"
