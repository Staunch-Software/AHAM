"""Entry documents: the read-only view for the Document Viewer role. An entry's customer basics, photos and documents
only, in the branches the user is scoped to (the same scope as the entries list)."""
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_perm
from app.api.v1.entries import get_scoped_entry, list_query
from app.core.db import get_session
from app.models import Branch, Photo, SankalpEntry, User
from app.models.documents import EntryDocument
from app.services.sankalp import rules
from app.services.tabular import parse_date
from app.storage.base import sign_file_url

router = APIRouter(tags=["entry-documents"])


def _summary(e: SankalpEntry, so: User | None, branch: Branch | None, photos: int, docs: int) -> dict:
    return {
        "id": str(e.id), "entry_code": e.entry_code, "entry_date": e.entry_date,
        "category_label": rules.CATEGORIES.get(e.category, e.category), "cp_subtype_label": e.cp_subtype_label,
        "person_name": e.person_name, "phone": e.phone,
        "branch_id": str(e.branch_id), "branch_name": branch.name if branch else None,
        "so_name": so.full_name if so else None,
        "photo_count": photos, "document_count": docs,
    }


@router.get("/entry-documents")
async def list_entry_documents(
    q: str | None = None, branch_id: uuid.UUID | None = None, category: str | None = None,
    date_from: str | None = None, date_to: str | None = None,
    page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=200),
    user: User = Depends(require_perm("documents.browse")), s: AsyncSession = Depends(get_session),
):
    try:
        df, dt = parse_date(date_from), parse_date(date_to)
    except ValueError as err:
        raise HTTPException(422, str(err))
    stmt = await list_query(s, user, q=q, branch_id=branch_id, category=category, date_from=df, date_to=dt)
    total = (await s.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    rows = (await s.execute(stmt.order_by(SankalpEntry.entry_date.desc(), SankalpEntry.submitted_at_device.desc())
                            .offset((page - 1) * page_size).limit(page_size))).all()
    ids = [e.id for e, *_ in rows]
    photos = dict((await s.execute(select(Photo.entry_id, func.count()).where(
        Photo.entry_id.in_(ids), Photo.upload_status == "complete").group_by(Photo.entry_id))).all())
    docs = dict((await s.execute(select(EntryDocument.entry_id, func.count()).where(
        EntryDocument.entry_id.in_(ids)).group_by(EntryDocument.entry_id))).all())
    items = [_summary(e, so, branch, photos.get(e.id, 0), docs.get(e.id, 0)) for e, so, branch, _region in rows]
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.get("/entry-documents/{entry_id}")
async def entry_documents_detail(
    entry_id: uuid.UUID, user: User = Depends(require_perm("documents.browse")), s: AsyncSession = Depends(get_session),
):
    e = await get_scoped_entry(s, user, entry_id)
    so = await s.get(User, e.so_user_id)
    branch = await s.get(Branch, e.branch_id)
    photos = (await s.execute(select(Photo).where(Photo.entry_id == e.id, Photo.upload_status == "complete")
                              .order_by(Photo.photo_captured_at_device))).scalars().all()
    return {
        "entry": {
            "id": str(e.id), "entry_code": e.entry_code, "entry_date": e.entry_date,
            "category_label": rules.CATEGORIES.get(e.category, e.category), "cp_subtype_label": e.cp_subtype_label,
            "person_name": e.person_name, "phone": e.phone, "purpose": e.purpose, "description": e.description,
            "branch_name": branch.name if branch else None, "so_name": so.full_name if so else None,
        },
        "photos": [{
            "photo_id": str(p.id), "captured_at": p.photo_captured_at_device,
            "url": sign_file_url(str(p.id), "original"), "thumb_url": sign_file_url(str(p.id), "thumb"),
        } for p in photos],
    }
