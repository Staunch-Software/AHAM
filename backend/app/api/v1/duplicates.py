"""Entries refused because the mobile number was entered too recently: the SO sees why and may ask the system admin to
accept one; the admin accepts (the entry is then saved as it was made) or rejects."""
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_perm
from app.api.v1.entries import EntryIn, add_entry, finish_entry, unused_photos
from app.core.db import get_session
from app.models import Branch, CpSubtype, RefusedEntry, SankalpEntry, User
from app.services import duplicates
from app.services.reference import audit
from app.services.sankalp import rules
from app.workers.outbox import notify_outbox

router = APIRouter(tags=["duplicates"])


class RequestIn(BaseModel):
    note: str = Field(min_length=1, max_length=500)


class DecisionIn(BaseModel):
    note: str | None = Field(None, max_length=500)


async def _row(s: AsyncSession, r: RefusedEntry) -> dict:
    existing = await s.get(SankalpEntry, r.existing_entry_id)
    made = await s.get(SankalpEntry, r.entry_id) if r.entry_id else None
    so = await s.get(User, r.so_user_id)
    branch = await s.get(Branch, so.branch_id) if so.branch_id else None
    b = r.body
    return {"id": str(r.id), "idempotency_key": r.idempotency_key, "status": r.status, "reason": r.reason,
            "person_name": b["person_name"], "phone": r.phone, "category": b["category"],
            "category_label": rules.CATEGORIES.get(b["category"], b["category"]),
            "purpose": b.get("purpose"), "description": b["description"], "submitted_at_device": b["submitted_at_device"],
            "so_name": so.full_name, "so_employee_code": so.employee_code, "branch_name": branch.name if branch else None,
            "request_note": r.request_note, "requested_at": r.requested_at, "decision_note": r.decision_note,
            "decided_at": r.decided_at, "existing": await duplicates.describe(s, existing),
            "entry_id": str(made.id) if made else None, "entry_code": made.entry_code if made else None,
            "received_at_server": made.received_at_server if made else None}


@router.get("/entries/refused")
async def my_refused(user: User = Depends(require_perm("entries.create")), s: AsyncSession = Depends(get_session)):
    """The SO's own refused entries, newest first."""
    rows = (await s.execute(select(RefusedEntry).where(
        RefusedEntry.company_id == user.company_id, RefusedEntry.so_user_id == user.id)
        .order_by(RefusedEntry.created_at.desc()).limit(200))).scalars().all()
    return {"items": [await _row(s, r) for r in rows]}


@router.post("/entries/refused/{refused_id}/request")
async def ask_admin(refused_id: uuid.UUID, body: RequestIn, user: User = Depends(require_perm("entries.create")),
                    s: AsyncSession = Depends(get_session)):
    r = await s.get(RefusedEntry, refused_id, with_for_update=True)
    if not r or r.so_user_id != user.id:
        raise HTTPException(404, "Not found")
    if r.status not in ("refused", "requested"):
        raise HTTPException(409, f"This entry was already {r.status}")
    note = body.note.strip()
    if not note:
        raise HTTPException(422, "Write why this entry should be accepted")
    r.status, r.request_note, r.requested_at = "requested", note, datetime.now(timezone.utc)
    audit(s, user, "duplicate.request", "refused_entry", r.id)
    await s.commit()
    return await _row(s, r)


@router.get("/duplicate-requests")
async def list_requests(status: Literal["requested", "accepted", "rejected"] = "requested",
                        page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100),
                        admin: User = Depends(require_perm("settings.manage")), s: AsyncSession = Depends(get_session)):
    stmt = select(RefusedEntry).where(RefusedEntry.company_id == admin.company_id, RefusedEntry.status == status)
    total = (await s.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    rows = (await s.execute(stmt.order_by(RefusedEntry.requested_at.desc())
                            .offset((page - 1) * page_size).limit(page_size))).scalars().all()
    return {"items": [await _row(s, r) for r in rows], "total": total, "page": page, "page_size": page_size}


async def _waiting(s: AsyncSession, admin: User, refused_id: uuid.UUID) -> RefusedEntry:
    r = await s.get(RefusedEntry, refused_id, with_for_update=True)
    if not r or r.company_id != admin.company_id:
        raise HTTPException(404, "Not found")
    if r.status != "requested":
        raise HTTPException(409, "This request is not waiting for a decision")
    return r


@router.post("/duplicate-requests/{refused_id}/accept")
async def accept(refused_id: uuid.UUID, body: DecisionIn, admin: User = Depends(require_perm("settings.manage")),
                 s: AsyncSession = Depends(get_session)):
    r = await _waiting(s, admin, refused_id)
    so = await s.get(User, r.so_user_id)
    if not so.branch_id:
        raise HTTPException(409, "The Sales Officer is no longer on the roster of any branch")
    data = EntryIn.model_validate(r.body)
    subtype = await s.get(CpSubtype, data.cp_subtype_id) if data.cp_subtype_id else None
    photos = await unused_photos(s, so.id, data.photo_ids)
    received = datetime.now(timezone.utc)
    await duplicates.lock_phone(s, admin.company_id, r.phone)
    e = await add_entry(s, so, category=data.category, subtype=subtype, name=data.person_name.strip(), phone=r.phone,
                        phone_raw=data.phone, description=data.description.strip(), keka_photo_time=data.keka_photo_time,
                        submitted_at=data.submitted_at_device, tz_offset=data.device_tz_offset_min, received=received,
                        idempotency_key=r.idempotency_key, client_entry_id=data.client_entry_id,
                        req_hash=r.request_hash, location=data.location,
                        clock_at_last_contact=data.device_clock_at_last_contact, photo_count=len(photos),
                        purpose=(data.purpose or "").strip() or None)
    await finish_entry(s, so, e, photos, data.client_entry_id, received, actor_id=so.id,
                       detail={"accepted_by": admin.full_name, "repeat_number": True})
    r.status, r.entry_id = "accepted", e.id
    r.decided_by, r.decided_at, r.decision_note = admin.id, received, (body.note or "").strip() or None
    audit(s, admin, "duplicate.accept", "refused_entry", r.id, {"entry_code": e.entry_code})
    await s.commit()
    notify_outbox()
    return await _row(s, r)


@router.post("/duplicate-requests/{refused_id}/reject")
async def reject(refused_id: uuid.UUID, body: DecisionIn, admin: User = Depends(require_perm("settings.manage")),
                 s: AsyncSession = Depends(get_session)):
    r = await _waiting(s, admin, refused_id)
    r.status, r.decided_by, r.decided_at = "rejected", admin.id, datetime.now(timezone.utc)
    r.decision_note = (body.note or "").strip() or None
    audit(s, admin, "duplicate.reject", "refused_entry", r.id)
    await s.commit()
    return await _row(s, r)
