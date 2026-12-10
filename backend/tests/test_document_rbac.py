"""Tests for Document role permissions and access controls."""
import io
import pytest
from tests.conftest import as_
from tests.test_calling_flow import Flow, clock  # noqa: F401


@pytest.mark.asyncio
async def test_document_rbac_restrictions(client, tenant_a, clock):
    f = Flow(client, tenant_a)

    # Create an entry
    e = await f.entry("so1", day="2026-10-20")
    eid = e["id"]

    # 1. Branch Manager can upload a document
    file_bytes = b"%PDF-1.4 test document content"
    files = {"file": ("aadhaar.pdf", io.BytesIO(file_bytes), "application/pdf")}
    res_upload = await client.post(
        f"/api/v1/entries/{eid}/documents",
        headers=await f("bm1"),
        files=files,
        data={"category": "kyc", "sub_type": "Aadhaar Card", "notes": "Verified"},
    )
    assert res_upload.status_code == 201, res_upload.text
    doc = res_upload.json()
    doc_id = doc["id"]

    # 2. View/List allowed for Region Manager, Cluster Manager, Business Manager, Admin, BM, SO
    for key in ("rm1", "cm1", "bizm", "admin", "bm1", "so1"):
        res_list = await client.get(f"/api/v1/entries/{eid}/documents", headers=await f(key))
        assert res_list.status_code == 200, f"Role {key} failed to list documents: {res_list.text}"
        docs = res_list.json()
        assert len(docs) >= 1
        assert docs[0]["id"] == doc_id

    # 3. Upload/Manage is REFUSED for Region Manager, Cluster Manager, Business Manager, Admin (403 Forbidden)
    for key in ("rm1", "cm1", "bizm", "admin"):
        bad_files = {"file": ("test.pdf", io.BytesIO(b"data"), "application/pdf")}
        res_bad_upload = await client.post(
            f"/api/v1/entries/{eid}/documents",
            headers=await f(key),
            files=bad_files,
            data={"category": "other"},
        )
        assert res_bad_upload.status_code == 403, f"Key {key} should be forbidden from uploading documents"

        res_bad_delete = await client.delete(
            f"/api/v1/entries/{eid}/documents/{doc_id}",
            headers=await f(key),
        )
        assert res_bad_delete.status_code == 403, f"Key {key} should be forbidden from deleting documents"

    # 4. Branch Manager can delete the document
    res_delete = await client.delete(
        f"/api/v1/entries/{eid}/documents/{doc_id}",
        headers=await f("bm1"),
    )
    assert res_delete.status_code == 204


@pytest.mark.asyncio
async def test_document_raw_upload_for_mobile(client, tenant_a, clock):
    """The mobile app never sends multipart/form-data: it PUTs raw bytes with metadata in the query string, same as
    its photo uploads. A Sales Officer (mobile-only) can use this to attach a document to their own entry."""
    f = Flow(client, tenant_a)
    e = await f.entry("so1", day="2026-10-20")
    eid = e["id"]

    file_bytes = b"\xff\xd8\xff fake jpeg bytes"
    res = await client.post(
        f"/api/v1/entries/{eid}/documents/raw",
        headers={**(await f("so1")), "Content-Type": "image/jpeg"},
        params={"category": "kyc", "sub_type": "Aadhaar Card", "file_name": "aadhaar.jpg"},
        content=file_bytes,
    )
    assert res.status_code == 201, res.text
    doc = res.json()
    assert doc["category"] == "kyc"
    assert doc["sub_type"] == "Aadhaar Card"
    assert doc["file_name"] == "aadhaar.jpg"
    assert doc["mime_type"] == "image/jpeg"
    assert doc["size_bytes"] == len(file_bytes)

    # Other roles the SO's scope wouldn't reach are refused the same way the existing route is
    res_bad = await client.post(
        f"/api/v1/entries/{eid}/documents/raw",
        headers={**(await f("admin")), "Content-Type": "image/jpeg"},
        params={"category": "other"},
        content=b"data",
    )
    assert res_bad.status_code == 403


@pytest.mark.asyncio
async def test_document_upload_allows_files_over_one_megabyte(client, tenant_a, clock):
    """A phone photo or a scanned multi-page PDF is several MB: the body-size guard gives document uploads the upload
    limit, not the 1 MB JSON limit (which answered "Request body too large" to most document scans)."""
    from app.core.config import get_settings

    f = Flow(client, tenant_a)
    e = await f.entry("so1", day="2026-10-20")
    eid = e["id"]
    big = b"%PDF-1.4\n" + b"\x00" * (3 * 1024 * 1024)  # a real file type: documents are checked by their bytes

    res = await client.post(
        f"/api/v1/entries/{eid}/documents/raw",
        headers={**(await f("so1")), "Content-Type": "application/octet-stream"},
        params={"category": "income", "file_name": "statement.pdf"},
        content=big,
    )
    assert res.status_code == 201, res.text
    assert res.json()["size_bytes"] == len(big)

    res_form = await client.post(
        f"/api/v1/entries/{eid}/documents",
        headers=await f("bm1"),
        data={"category": "income"},
        files={"file": ("statement.pdf", io.BytesIO(big), "application/octet-stream")},
    )
    assert res_form.status_code == 201, res_form.text

    too_big = b"\x00" * (get_settings().max_upload_bytes + 1024 * 1024)
    res_big = await client.post(
        f"/api/v1/entries/{eid}/documents/raw",
        headers={**(await f("so1")), "Content-Type": "application/octet-stream"},
        params={"category": "income", "file_name": "huge.bin"},
        content=too_big,
    )
    assert res_big.status_code == 413
