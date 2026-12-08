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
from app.core.db import get_session
from app.models.documents import EntryDocument
from app.models.org import User
from app.services.document_text import extract
from app.storage.base import get_storage, key_prefix, region_branch_segments, sign_document_url, verify_document_sig

log = logging.getLogger("fieldsync.documents")
router = APIRouter(tags=["documents"])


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


async def _create_document(
    session: AsyncSession,
    user: User,
    entry,
    content: bytes,
    filename: str,
    mime: str,
    category: str,
    sub_type: str | None,
    notes: str | None,
) -> EntryDocument:
    """Shared by both upload routes: validate the bytes, store them, and record the attachment."""
    if not content:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Uploaded file is empty")
    max_bytes = get_settings().max_upload_bytes
    if len(content) > max_bytes:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, f"File exceeds {max_bytes // (1024 * 1024)}MB limit")

    doc_id = uuid.uuid4()
    clean_filename = "".join(c for c in (filename or f"doc_{doc_id}.jpg") if c.isalnum() or c in ".-_ ")
    now = datetime.now(timezone.utc)
    region_code, branch_code = await region_branch_segments(session, entry.branch_id)
    entry_ref = "".join(c for c in (entry.entry_code or str(entry.id)) if c.isalnum() or c in "-_")
    prefix = f"{key_prefix(now.year, region_code, branch_code, now.month)}/{entry_ref}"
    ext = clean_filename.rsplit(".", 1)[-1].lower() if "." in clean_filename else "bin"
    storage_key = f"{prefix}/{doc_id}.{ext}"

    get_storage().put(storage_key, content)

    clean_category = category.lower().strip()
    extracted: dict = {}
    try:
        extracted = extract(content, mime or "application/octet-stream", clean_category)
    except Exception:
        log.exception("OCR/summarize failed for document %s (entry %s); stored without extracted text", doc_id, entry.id)

    doc = EntryDocument(
        id=doc_id,
        company_id=user.company_id,
        entry_id=entry.id,
        uploaded_by=user.id,
        category=clean_category,
        sub_type=sub_type.strip() if sub_type else None,
        file_name=clean_filename,
        mime_type=mime or "application/octet-stream",
        size_bytes=len(content),
        storage_key=storage_key,
        notes=notes.strip() if notes else None,
        ocr_text=extracted.get("ocr_text"),
        ocr_engine=extracted.get("ocr_engine"),
        ocr_confidence=extracted.get("ocr_confidence"),
        ocr_processed_at=datetime.now(timezone.utc) if extracted else None,
        summary=extracted.get("summary"),
    )
    session.add(doc)
    await session.commit()
    await session.refresh(doc)
    return doc


@router.post("/entries/{entry_id}/documents", status_code=status.HTTP_201_CREATED)
async def upload_document(
    entry_id: uuid.UUID,
    file: UploadFile = File(...),
    category: str = Form("other"),
    sub_type: str | None = Form(None),
    notes: str | None = Form(None),
    user: User = Depends(require_perm("documents.manage")),
    session: AsyncSession = Depends(get_session),
):
    """Upload or scan a document (KYC, income proof, property doc) and attach to entry. Multipart form (admin-web)."""
    e = await get_scoped_entry(session, user, entry_id)
    content = await file.read()
    doc = await _create_document(
        session, user, e, content, file.filename or f"doc_{uuid.uuid4()}.jpg",
        file.content_type or "application/octet-stream", category, sub_type, notes,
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
    user: User = Depends(require_perm("documents.manage")),
    session: AsyncSession = Depends(get_session),
):
    """Same attachment as POST /documents, but the body is the raw file bytes with metadata in the query string
    (the mobile app's own upload style, which never sends multipart/form-data)."""
    e = await get_scoped_entry(session, user, entry_id)
    content = await request.body()
    mime = request.headers.get("content-type") or "application/octet-stream"
    doc = await _create_document(session, user, e, content, file_name or f"doc_{uuid.uuid4()}.jpg", mime, category, sub_type, notes)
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
    return Response(
        content=data,
        media_type=doc.mime_type,
        headers={
            "Content-Disposition": f'inline; filename="{doc.file_name}"',
            "Cache-Control": "private, max-age=300",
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
        media_type=doc.mime_type,
        headers={
            "Content-Disposition": f'attachment; filename="{doc.file_name}"',
            "Cache-Control": "private, max-age=60",
        },
    )
