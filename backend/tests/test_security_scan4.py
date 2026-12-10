"""Checkmarx Fusion scan, 10 December 2026: the real problems (docs/checkmarx-scan-2026-12-10.md).

Findings 29 and 30: a document's type is read from its bytes, never taken from the uploader, and only PDFs and photos
are shown in the browser. Problem B: OCR reads a bounded number of pages of bounded size. Finding 59: an Excel export
is bounded and built off the request loop. (Problem A, the roster import, is in test_reference_imports.py.)
All files here are made up.
"""
import io
import zipfile

import pytest

from tests.conftest import jpeg_bytes
from tests.test_calling_flow import Flow, clock  # noqa: F401 - registers the fixture

pytestmark = pytest.mark.usefixtures("clock")

PDF = b"%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"


def _docx() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", "<w:document/>")
    return buf.getvalue()


async def _raw(client, f, eid, data: bytes, mime: str, name: str):
    return await client.post(f"/api/v1/entries/{eid}/documents/raw", headers={**(await f("so1")), "Content-Type": mime},
                             params={"category": "kyc", "file_name": name}, content=data)


@pytest.mark.asyncio
async def test_documents_that_could_run_in_the_browser_are_refused(client, tenant_a):
    f = Flow(client, tenant_a)
    eid = (await f.entry("so1", day="2026-10-20"))["id"]
    html = b"<!doctype html><script src='/api/v1/documents/x/view'></script><h1>Sign in</h1>"
    svg = b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"
    for data, mime, name in ((html, "image/png", "id.png"), (html, "text/html", "page.html"), (svg, "image/svg+xml", "logo.svg"),
                             (b"fetch('/x')", "text/javascript", "a.js"), (b"PK\x03\x04 not a zip", "application/zip", "a.docx")):
        r = await _raw(client, f, eid, data, mime, name)
        assert r.status_code == 415, (name, r.text)
        assert "Upload a PDF, a photo" in r.json()["detail"]
    # the browser form route is checked the same way
    r = await client.post(f"/api/v1/entries/{eid}/documents", headers=await f("bm1"), data={"category": "kyc"},
                          files={"file": ("id.png", io.BytesIO(html), "image/png")})
    assert r.status_code == 415


@pytest.mark.asyncio
async def test_document_type_comes_from_the_bytes_and_views_are_safe(client, tenant_a):
    f = Flow(client, tenant_a)
    eid = (await f.entry("so1", day="2026-10-20"))["id"]

    # a real photo labelled as HTML is stored as the JPEG it is, with a matching file name
    r = await _raw(client, f, eid, jpeg_bytes(), "text/html", "aadhaar front.html")
    assert r.status_code == 201, r.text
    photo = r.json()
    assert photo["mime_type"] == "image/jpeg" and photo["file_name"] == "aadhaar front.jpg"
    v = await client.get(photo["url"])
    assert v.status_code == 200
    assert v.headers["content-type"] == "image/jpeg"
    assert v.headers["content-disposition"].startswith('inline; filename="aadhaar front.jpg"')
    assert v.headers["content-security-policy"] == "sandbox" and v.headers["x-content-type-options"] == "nosniff"

    # a PDF opens in the browser's own viewer (a sandbox would block it)
    pdf = (await _raw(client, f, eid, PDF, "application/octet-stream", "statement"))
    assert pdf.status_code == 201 and pdf.json()["mime_type"] == "application/pdf" and pdf.json()["file_name"] == "statement.pdf"
    v = await client.get(pdf.json()["url"])
    assert v.headers["content-type"] == "application/pdf" and v.headers["content-disposition"].startswith("inline")
    assert "content-security-policy" not in v.headers

    # a Word file is never shown in the browser: viewing it downloads it
    doc = await _raw(client, f, eid, _docx(), "application/octet-stream", "salary letter.docx")
    assert doc.status_code == 201 and doc.json()["mime_type"].endswith("wordprocessingml.document")
    v = await client.get(doc.json()["url"])
    assert v.headers["content-type"] == "application/octet-stream" and v.headers["content-disposition"].startswith("attachment")
    d = await client.get(doc.json()["url"].replace("/view", "/download"))
    assert d.headers["content-type"].endswith("wordprocessingml.document") and d.headers["content-security-policy"] == "sandbox"

    # a name in Tamil works (an HTTP header carries only Latin-1, so it goes in filename*)
    ta = await _raw(client, f, eid, PDF, "application/pdf", "ஆதார் அட்டை.pdf")
    assert ta.status_code == 201, ta.text
    v = await client.get(ta.json()["url"])
    assert v.status_code == 200 and "filename*=UTF-8''%E0%AE%86" in v.headers["content-disposition"]


@pytest.mark.asyncio
async def test_a_document_stored_before_the_check_is_only_downloaded(client, tenant_a):
    """Documents uploaded before this fix kept the uploader's type: one that claims HTML is served as a download."""
    import uuid

    from sqlalchemy import update

    from app.core.db import SessionLocal
    from app.models.documents import EntryDocument

    f = Flow(client, tenant_a)
    eid = (await f.entry("so1", day="2026-10-20"))["id"]
    doc = (await _raw(client, f, eid, PDF, "application/pdf", "old.pdf")).json()
    async with SessionLocal() as s:
        await s.execute(update(EntryDocument).where(EntryDocument.id == uuid.UUID(doc["id"])).values(mime_type="text/html"))
        await s.commit()
    for url in (doc["url"], doc["url"].replace("/view", "/download")):
        v = await client.get(url)
        assert v.headers["content-type"] == "application/octet-stream", url
        assert v.headers["content-disposition"].startswith("attachment") and v.headers["content-security-policy"] == "sandbox"


def test_sniffing_and_file_names():
    from app.services.file_types import DOC, XLS, XLSX, content_disposition, fit_name, sniff_document

    assert sniff_document(PDF) == "application/pdf"
    assert sniff_document(jpeg_bytes()) == "image/jpeg"
    assert sniff_document(b"\x89PNG\r\n\x1a\n" + b"\x00" * 8) == "image/png"
    assert sniff_document(b"RIFF\x00\x00\x00\x00WEBPVP8 ") == "image/webp"
    assert sniff_document(b"\x00\x00\x00\x18ftypheic\x00\x00") == "image/heic"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("xl/workbook.xml", "<workbook/>")
    assert sniff_document(buf.getvalue()) == XLSX
    ole = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 8
    assert sniff_document(ole, "sheet.xls") == XLS and sniff_document(ole, "letter.doc") == DOC
    for bad in (b"", b"<html>", b"<?xml version='1.0'?><svg/>", b"BMxx", b"GIF8", b"PK\x03\x04junk"):
        assert sniff_document(bad) is None, bad
    assert fit_name("scan", "application/pdf") == "scan.pdf"
    assert fit_name("photo.JPEG", "image/jpeg") == "photo.JPEG"
    assert fit_name("a" * 300 + ".pdf", "application/pdf") == "a" * 196 + ".pdf"
    assert content_disposition("inline", 'x"; y.pdf') == "inline; filename=\"x_ y.pdf\"; filename*=UTF-8''x%22%3B%20y.pdf"


def test_ocr_reads_a_bounded_number_of_pages_of_bounded_size():
    import pypdfium2 as pdfium

    from app.services import ocr

    pdf = pdfium.PdfDocument.new()
    for _ in range(40):
        pdf.new_page(14400, 14400)  # 200 x 200 inches: about 3.6 billion pixels a page at 300 DPI
    buf = io.BytesIO()
    pdf.save(buf)
    sizes = [img.size for img in ocr._page_images(buf.getvalue(), "application/pdf")]
    assert len(sizes) == ocr.MAX_PAGES
    assert all(w * h <= ocr.MAX_PAGE_PIXELS * 1.001 for w, h in sizes)
    # an ordinary A4 page keeps the full 300 DPI
    a4 = pdfium.PdfDocument.new()
    a4.new_page(595, 842)
    buf = io.BytesIO()
    a4.save(buf)
    (w, h), = [img.size for img in ocr._page_images(buf.getvalue(), "application/pdf")]
    assert abs(w - 595 * 300 / 72) <= 1 and abs(h - 842 * 300 / 72) <= 1

    # a huge image is refused from its header, before it is decoded
    from PIL import Image

    big = io.BytesIO()
    Image.new("1", (6000, 4000)).save(big, "PNG")
    with pytest.raises(ocr.TooLarge):
        list(ocr._page_images(big.getvalue(), "image/png"))


@pytest.mark.asyncio
async def test_excel_export_is_bounded(client, tenant_a, monkeypatch):
    from openpyxl import load_workbook

    from app.api.v1 import exports

    f = Flow(client, tenant_a)
    h = await f("so1")
    ok = await client.post("/api/v1/exports/xlsx", headers=h,
                           json={"name": "Entries", "header": ["=HYPERLINK(\"x\")", "Name"], "rows": [["=1+1", "Ravi"], [5, None]]})
    assert ok.status_code == 200, ok.text
    ws = load_workbook(io.BytesIO(ok.content)).active
    assert [c.value for c in ws[1]] == ["'=HYPERLINK(\"x\")", "Name"]  # the header is kept as text too
    assert [c.value for c in ws[2]] == ["'=1+1", "Ravi"]

    wide = await client.post("/api/v1/exports/xlsx", headers=h, json={"name": "x", "header": ["a"], "rows": [[0] * 81]})
    assert wide.status_code == 422
    long = await client.post("/api/v1/exports/xlsx", headers=h, json={"name": "x", "header": ["a"], "rows": [["y" * 32_768]]})
    assert long.status_code == 422
    monkeypatch.setattr(exports, "MAX_CELLS", 10)
    many = await client.post("/api/v1/exports/xlsx", headers=h, json={"name": "x", "header": ["a"], "rows": [[1, 2, 3]] * 4})
    assert many.status_code == 422 and "too large to export" in many.text
