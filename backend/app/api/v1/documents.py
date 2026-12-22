import asyncio
from datetime import datetime, timezone
import logging
import uuid
from typing import Annotated
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_user_any, require_perm
from app.api.v1.entries import get_scoped_entry
from app.core.config import get_settings
from app.core.db import SessionLocal, get_session
from app.models.documents import EntryDocument
from app.models.org import User
from app.services.checklist import PEOPLE
from app.services.document_text import extract
from app.services.file_types import (
    ACCEPTED_TEXT, EXTENSIONS, INLINE, content_disposition, fit_name, sniff_document,
)
from app.storage.base import get_storage, key_prefix, region_branch_segments, sign_document_url, verify_document_sig

log = logging.getLogger("fieldsync.documents")
router = APIRouter(tags=["documents"])
# OCR (and the optional summary) runs off the request loop, two documents at a time, so one large upload never
# stalls the API or fills the server's memory with several at once (Checkmarx scan, problem B)
_OCR_SLOTS = asyncio.Semaphore(2)


_SAFE_HEADERS = {"X-Content-Type-Options": "nosniff"}


def _doc_dict(d: EntryDocument, uploader_name: str | None = None) -> dict:
    return {
        "id": str(d.id),
        "entry_id": str(d.entry_id),
        "category": d.category,
        "sub_type": d.sub_type,
        "file_name": d.file_name,
        "mime_type": d.mime_type,
        "size_bytes": d.size_bytes,
        "notes": d.notes,
        "applicant": d.applicant,
        "created_at": d.created_at.isoformat() if d.created_at else None,
        "uploaded_by": str(d.uploaded_by),
        "uploaded_by_name": uploader_name,
        "url": sign_document_url(str(d.id)),
        "ocr_text": d.ocr_text,
        "ocr_engine": d.ocr_engine,
        "ocr_confidence": d.ocr_confidence,
        "summary": d.summary,
    }


@router.get("/entries/{entry_id}/documents")
async def list_documents(
    entry_id: uuid.UUID,
    user: User = Depends(require_perm("documents.view")),
    session: AsyncSession = Depends(get_session),
):
    """List all attached customer documents and certificates for this entry."""
    e = await get_scoped_entry(session, user, entry_id)
    q = (
        select(EntryDocument, User.full_name)
        .outerjoin(User, User.id == EntryDocument.uploaded_by)
        .where(EntryDocument.entry_id == e.id, EntryDocument.company_id == user.company_id)
        .order_by(EntryDocument.created_at.desc())
    )
    rows = (await session.execute(q)).all()
    return [_doc_dict(d, name) for d, name in rows]


# The document groups of the attach dialogs (mobile src/lib/docTypes.ts, web DocumentAttachModal.tsx); within a group
# the type is free text (a listed type, or the name typed for "Others")
DOC_GROUPS = ("kyc", "income", "property", "application", "other")
MAX_SUB_TYPE = 100
MAX_NOTES = 2000


def _check_meta(category: str, sub_type: str | None, notes: str | None) -> tuple[str, str | None, str | None]:
    """The group, type and notes as stored; a 422 that says what to fix instead of a database error (scan finding 57)."""
    group = (category or "").lower().strip()
    if group not in DOC_GROUPS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            f"Unknown document group '{category[:50]}'. Use one of: {', '.join(DOC_GROUPS)}")
    kind = " ".join(sub_type.split()) if sub_type else None
    if kind and len(kind) > MAX_SUB_TYPE:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            f"The document name can be up to {MAX_SUB_TYPE} characters")
    text = notes.strip() if notes else None
    if text and len(text) > MAX_NOTES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Notes can be up to {MAX_NOTES} characters")
    return group, kind or None, text or None


async def _create_document(
    session: AsyncSession,
    user: User,
    entry,
    content: bytes,
    filename: str,
    category: str,
    sub_type: str | None,
    notes: str | None,
    applicant: str = "applicant",
) -> EntryDocument:
    """Shared by both upload routes: validate the bytes, store them, and record the attachment."""
    clean_category, clean_sub_type, clean_notes = _check_meta(category, sub_type, notes)
    if applicant not in PEOPLE:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Say whose document it is: applicant or co_applicant")
    if not content:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Uploaded file is empty")
    max_bytes = get_settings().max_upload_bytes
    if len(content) > max_bytes:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, f"File exceeds {max_bytes // (1024 * 1024)}MB limit")

    # the type is read from the file itself; what the uploader says it is is never trusted (scan findings 29, 30)
    mime = sniff_document(content, filename or "")
    if mime is None:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, f"This file type is not accepted. {ACCEPTED_TEXT}")

    doc_id = uuid.uuid4()
    clean_filename = fit_name("".join(c for c in (filename or f"doc_{doc_id}") if c.isalnum() or c in ".-_ "), mime)
    now = datetime.now(timezone.utc)
    region_code, branch_code = await region_branch_segments(session, entry.branch_id)
    entry_ref = "".join(c for c in (entry.entry_code or str(entry.id)) if c.isalnum() or c in "-_")
    prefix = f"{key_prefix(now.year, region_code, branch_code, now.month)}/{entry_ref}"
    storage_key = f"{prefix}/{doc_id}.{EXTENSIONS[mime][0]}"

    get_storage().put(storage_key, content)

    doc = EntryDocument(
        id=doc_id,
        company_id=user.company_id,
        entry_id=entry.id,
        uploaded_by=user.id,
        category=clean_category,
        sub_type=clean_sub_type,
        file_name=clean_filename,
        mime_type=mime,
        size_bytes=len(content),
        storage_key=storage_key,
        notes=clean_notes,
        applicant=applicant,
    )
    session.add(doc)
    await session.commit()
    await session.refresh(doc)
    # OCR (tesseract on a PDF can take minutes) runs after the reply: the phone gives up on a slow upload, and the
    # file is already stored, so the uploader must never wait for text extraction
    task = asyncio.create_task(_extract_later(doc_id, content, mime, clean_category))
    _BG_TASKS.add(task)
    task.add_done_callback(_BG_TASKS.discard)
    return doc


_BG_TASKS: set[asyncio.Task] = set()


async def _extract_later(doc_id: uuid.UUID, content: bytes, mime: str, category: str) -> None:
    """Reads the document's text and fills it in on the stored row; failures leave the document without text."""
    try:
        async with _OCR_SLOTS:
            extracted = await asyncio.to_thread(extract, content, mime, category)
        if not extracted:
            return
        async with SessionLocal() as s:
            d = await s.get(EntryDocument, doc_id)
            if d is None:  # deleted before the text was ready
                return
            d.ocr_text = extracted.get("ocr_text")
            d.ocr_engine = extracted.get("ocr_engine")
            d.ocr_confidence = extracted.get("ocr_confidence")
            d.ocr_processed_at = datetime.now(timezone.utc)
            d.summary = extracted.get("summary")
            await s.commit()
    except Exception:
        log.exception("OCR/summarize failed for document %s; stored without extracted text", doc_id)


@router.post("/entries/{entry_id}/documents", status_code=status.HTTP_201_CREATED)
async def upload_document(
    entry_id: uuid.UUID,
    file: UploadFile = File(...),
    category: str = Form("other"),
    sub_type: str | None = Form(None),
    notes: str | None = Form(None),
    applicant: str = Form("applicant"),
    user: User = Depends(require_perm("documents.manage")),
    session: AsyncSession = Depends(get_session),
):
    """Upload or scan a document (KYC, income proof, property doc) and attach to entry. Multipart form (admin-web)."""
    e = await get_scoped_entry(session, user, entry_id)
    content = await file.read()
    doc = await _create_document(
        session, user, e, content, file.filename or f"doc_{uuid.uuid4()}", category, sub_type, notes, applicant,
    )
    return _doc_dict(doc, user.full_name)


@router.post("/entries/{entry_id}/documents/raw", status_code=status.HTTP_201_CREATED)
async def upload_document_raw(
    entry_id: uuid.UUID,
    request: Request,
    category: str = Query("other"),
    sub_type: str | None = Query(None),
    notes: str | None = Query(None),
    file_name: str | None = Query(None),
    applicant: str = Query("applicant"),
    user: User = Depends(require_perm("documents.manage")),
    session: AsyncSession = Depends(get_session),
):
    """Same attachment as POST /documents, but the body is the raw file bytes with metadata in the query string
    (the mobile app's own upload style, which never sends multipart/form-data)."""
    e = await get_scoped_entry(session, user, entry_id)
    content = await request.body()
    doc = await _create_document(session, user, e, content, file_name or f"doc_{uuid.uuid4()}", category, sub_type, notes,
                                 applicant)
    return _doc_dict(doc, user.full_name)


@router.delete("/entries/{entry_id}/documents/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    entry_id: uuid.UUID,
    doc_id: uuid.UUID,
    user: User = Depends(require_perm("documents.manage")),
    session: AsyncSession = Depends(get_session),
):
    """Delete an attached document."""
    e = await get_scoped_entry(session, user, entry_id)
    doc = await session.get(EntryDocument, doc_id)
    if not doc or doc.entry_id != e.id or doc.company_id != user.company_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")

    try:
        get_storage().delete(doc.storage_key)
    except Exception:
        pass  # best-effort storage cleanup

    await session.delete(doc)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/documents/{doc_id}/view")
async def view_document(
    doc_id: uuid.UUID,
    exp: int | None = Query(None),
    sig: str | None = Query(None),
    session: AsyncSession = Depends(get_session),
):
    """View an attached document or certificate (inline display). Verified via signed token."""
    if exp is None or sig is None or not verify_document_sig(str(doc_id), exp, sig):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Invalid or expired document link")

    doc = await session.get(EntryDocument, doc_id)
    if not doc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")

    store = get_storage()
    if not store.exists(doc.storage_key):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document file missing from storage")

    data = store.read(doc.storage_key)
    # Only PDFs and photos are shown in the browser. Anything else, including a document stored before the type was
    # read from the file, is a plain download that the browser never runs (scan findings 29, 30).
    inline = doc.mime_type in INLINE
    return Response(
        content=data,
        media_type=doc.mime_type if inline else "application/octet-stream",
        headers={
            "Content-Disposition": content_disposition("inline" if inline else "attachment", doc.file_name),
            "Cache-Control": "private, max-age=300",
            **_SAFE_HEADERS,
            # a sandboxed photo cannot run anything; a PDF is left to the browser's own viewer, which a sandbox blocks
            **({} if doc.mime_type == "application/pdf" and inline else {"Content-Security-Policy": "sandbox"}),
        },
    )


@router.get("/documents/{doc_id}/download")
async def download_document(
    doc_id: uuid.UUID,
    exp: int | None = Query(None),
    sig: str | None = Query(None),
    session: AsyncSession = Depends(get_session),
):
    """Download an attached document or certificate."""
    if exp is None or sig is None or not verify_document_sig(str(doc_id), exp, sig):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Invalid or expired document link")

    doc = await session.get(EntryDocument, doc_id)
    if not doc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")

    store = get_storage()
    if not store.exists(doc.storage_key):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document file missing from storage")

    data = store.read(doc.storage_key)
    return Response(
        content=data,
        media_type=doc.mime_type if doc.mime_type in EXTENSIONS else "application/octet-stream",
        headers={
            "Content-Disposition": content_disposition("attachment", doc.file_name),
            "Cache-Control": "private, max-age=60",
            "Content-Security-Policy": "sandbox",
            **_SAFE_HEADERS,
        },
    )
