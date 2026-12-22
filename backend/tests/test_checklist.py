"""The loan checklist: which items a loan needs, switching them, adding them, and the login it holds back."""
import pytest

from tests.conftest import as_, make_entry

PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"


async def _checklist(client, h, entry_id):
    r = await client.get(f"/api/v1/entries/{entry_id}/checklist", headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _set(client, h, entry_id, **body):
    r = await client.put(f"/api/v1/entries/{entry_id}/checklist", headers=h, json=body)
    assert r.status_code == 200, r.text
    return r.json()


async def _upload(client, h, entry_id, sub_type, applicant="applicant"):
    r = await client.post(f"/api/v1/entries/{entry_id}/documents/raw", headers=h, content=PDF,
                          params={"category": "other", "sub_type": sub_type, "applicant": applicant, "file_name": "a.pdf"})
    assert r.status_code == 201, r.text


async def collect_all(client, h, entry_id):
    """Uploads every missing file and records the IMD (the loan type and income must be set already)."""
    check = await _checklist(client, h, entry_id)
    for x in check["items"]:
        if not x["done"] and not x["payment"]:
            await _upload(client, h, entry_id, x["types"][0], x["applicant"])
    return await _set(client, h, entry_id, loan_type=check["loan_type_set"], income=check["income_set"],
                      has_co_applicant=check["has_co_applicant"], imd_paid_on="2026-10-20", imd_receipt_no="R-1")


@pytest.fixture
async def setup(client, tenant_a):
    so = await as_(client, tenant_a, "so1")
    entry = await make_entry(client, so)
    return tenant_a, so, entry["id"]


def keys(check):
    return {x["key"] for x in check["items"]}


async def test_items_follow_loan_type_and_income(client, setup):
    _, so, eid = setup
    check = await _checklist(client, so, eid)
    assert not check["complete"] and check["missing"][:2] == ["Loan type", "Income type"]

    check = await _set(client, so, eid, loan_type="Home purchase", income="Salaried")
    assert keys(check) == {"imd", "photo", "aadhaar", "pan", "bank_statement", "property_docs", "estimation_plan",
                           "sale_agreement", "salary_slip", "salary_certificate"}
    assert check["imd"]["amount"] == 2500

    check = await _set(client, so, eid, loan_type="BT + LAP", income="Self-employed")
    assert keys(check) == {"imd", "photo", "aadhaar", "pan", "bank_statement", "property_docs", "htr", "eb_bill",
                           "soa", "modtd", "msme", "business_bills"}
    assert check["imd"]["amount"] == 5000


async def test_co_applicant_needs_their_own_documents(client, setup):
    _, so, eid = setup
    await _set(client, so, eid, loan_type="LAP", income="Agriculture", has_co_applicant=True)
    await _upload(client, so, eid, "PAN Card")
    pans = {x["applicant"]: x["done"] for x in (await _checklist(client, so, eid))["items"] if x["key"] == "pan"}
    assert pans == {"applicant": True, "co_applicant": False}


async def test_a_home_loan_imd_does_not_cover_a_lap(client, setup):
    _, so, eid = setup
    await _set(client, so, eid, loan_type="Home purchase", income="Other", imd_paid_on="2026-10-20", imd_receipt_no="R-1")
    check = await _set(client, so, eid, loan_type="LAP", income="Other", imd_paid_on="2026-10-20", imd_receipt_no="R-1")
    assert not next(x for x in check["items"] if x["key"] == "imd")["done"]


async def test_admin_adds_and_switches_items(client, setup):
    t, so, eid = setup
    admin = await as_(client, t, "admin")
    await _set(client, so, eid, loan_type="LAP", income="Other")
    r = await client.post("/api/v1/checklist-items", headers=admin, json={"label": "Ration card", "applies": "lap"})
    assert r.status_code == 201, r.text
    assert (await client.post("/api/v1/checklist-items", headers=admin,
                              json={"label": "ration  card"})).status_code == 409
    assert "Ration card" in (await _checklist(client, so, eid))["missing"]

    r = await client.patch("/api/v1/checklist-items/eb_bill", headers=admin, json={"enabled": False})
    assert r.status_code == 200, r.text
    assert "eb_bill" not in keys(await _checklist(client, so, eid))
    await client.patch("/api/v1/checklist-items/eb_bill", headers=admin, json={"enabled": True})
    assert "eb_bill" in keys(await _checklist(client, so, eid))

    bm = await as_(client, t, "bm1")
    assert (await client.patch("/api/v1/checklist-items/pan", headers=bm, json={"enabled": False})).status_code == 403


async def test_items_can_be_edited_and_attached_files_still_count(client, setup):
    t, so, eid = setup
    admin = await as_(client, t, "admin")
    await _set(client, so, eid, loan_type="LAP", income="Other")
    items = (await client.post("/api/v1/checklist-items", headers=admin, json={"label": "Ration card"})).json()["items"]
    key = items[-1]["key"]
    await _upload(client, so, eid, "Ration card")

    r = await client.patch(f"/api/v1/checklist-items/{key}", headers=admin, json={"label": "Family card"})
    assert r.status_code == 200, r.text
    assert next(x for x in (await _checklist(client, so, eid))["items"] if x["key"] == key)["done"]

    await _upload(client, so, eid, "PAN Card")
    await client.patch("/api/v1/checklist-items/pan", headers=admin, json={"label": "PAN copy", "applies": "lap"})
    pan = next(x for x in (await _checklist(client, so, eid))["items"] if x["key"] == "pan")
    assert pan["label"] == "PAN copy" and pan["done"]

    url = "/api/v1/checklist-items/imd"
    assert (await client.patch(url, headers=admin, json={"per_applicant": True})).status_code == 422
    assert (await client.patch(url, headers=admin, json={"label": "Family card"})).status_code == 409


async def test_another_company_keeps_its_own_items(client, setup, tenant_b):
    t, _, _ = setup
    admin = await as_(client, t, "admin")
    await client.patch("/api/v1/checklist-items/pan", headers=admin, json={"enabled": False})
    other = await as_(client, tenant_b, "admin")
    items = (await client.get("/api/v1/checklist-items", headers=other)).json()["items"]
    assert next(i for i in items if i["key"] == "pan")["enabled"]
