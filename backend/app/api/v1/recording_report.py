"""The manager's view of voice recordings: which Sales Officers have entries without one, poor or failed ones, or a
phone with something switched off. The app reports its phone's state here."""
import uuid
from datetime import date, datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_perm
from app.core.db import get_session
from app.models import Branch, DeviceStatus, Recording, RecordingConsent, Region, SankalpEntry, User
from app.services.sankalp.ops import company_today
from app.services.scope import user_scope

router = APIRouter(tags=["recordings"])
FAILED = ("failed", "needs_action", "unavailable")
MAX_DAYS = 31


class DeviceIn(BaseModel):
    mic: bool
    location: bool
    gps: bool
    notifications: bool
    battery_saver: bool
    unrestricted: bool
    app_version: str = Field(min_length=1, max_length=20)


@router.post("/me/device-status", status_code=204)
async def report_device(body: DeviceIn, user: User = Depends(require_perm("entries.create")),
                        s: AsyncSession = Depends(get_session)):
    """The latest state only: one row per person, overwritten."""
    row = await s.get(DeviceStatus, user.id)
    if not row:
        row = DeviceStatus(user_id=user.id, company_id=user.company_id)
        s.add(row)
    for k, v in body.model_dump().items():
        setattr(row, k, v)
    row.reported_at = datetime.now(timezone.utc)
    await s.commit()
    return Response(status_code=204)


def _problems(d: DeviceStatus) -> list[str]:
    checks = [(d.mic, "Microphone not allowed"), (d.location, "Location not allowed"), (d.gps, "GPS off"),
              (d.notifications, "Notifications off"), (not d.battery_saver, "Battery saver on"),
              (d.unrestricted, "Battery restricted")]
    # GPS means nothing while location is not allowed
    return [text for ok, text in checks if not ok and not (text == "GPS off" and not d.location)]


@router.get("/compliance/recordings")
async def recording_report(date_from: date | None = None, date_to: date | None = None,
                           branch_id: uuid.UUID | None = None, region_id: uuid.UUID | None = None,
                           q: str | None = None, state: Literal["all", "attention"] = "all",
                           user: User = Depends(require_perm("compliance.read")),
                           s: AsyncSession = Depends(get_session)):
    """Per Sales Officer in the signed-in user's scope, for entries counted in the range (default: today)."""
    date_to = date_to or await company_today(s, user.company_id)
    date_from = date_from or date_to
    if date_to < date_from or (date_to - date_from).days >= MAX_DAYS:
        raise HTTPException(422, f"Choose up to {MAX_DAYS} days")
    query = (select(User, Branch.name, Region.name).outerjoin(Branch, Branch.id == User.branch_id)
             .outerjoin(Region, Region.id == Branch.region_id)
             .where(await user_scope(s, user), User.role == "sales_officer").order_by(Branch.name, User.full_name))
    if branch_id:
        query = query.where(User.branch_id == branch_id)
    if region_id:
        query = query.where(Branch.region_id == region_id)
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.where(User.full_name.ilike(like) | User.employee_code.ilike(like))
    people = [(u, b, r) for u, b, r in (await s.execute(query)).all()
              if not (u.exit_date and u.exit_date < date_from)]
    ids = [u.id for u, _, _ in people] or [uuid.uuid4()]

    in_range = [SankalpEntry.so_user_id.in_(ids), SankalpEntry.count_date >= date_from,
                SankalpEntry.count_date <= date_to]
    entries = (await s.execute(select(SankalpEntry.id, SankalpEntry.so_user_id, SankalpEntry.client_entry_id)
                               .where(*in_range))).all()
    recs: dict[uuid.UUID, list] = {}
    for entry_id, status, quality in (await s.execute(
            select(Recording.entry_id, Recording.status, Recording.voice_quality)
            .join(SankalpEntry, SankalpEntry.id == Recording.entry_id)
            .where(*in_range, Recording.status != "deleted"))).all():
        recs.setdefault(entry_id, []).append((status, quality))
    drafts = [c for _, _, c in entries if c]
    declined = set((await s.execute(select(RecordingConsent.so_user_id, RecordingConsent.draft_id).where(
        RecordingConsent.so_user_id.in_(ids), RecordingConsent.draft_id.in_(drafts),
        RecordingConsent.decision == "declined"))).all()) if drafts else set()
    devices = {d.user_id: d for d in (await s.execute(
        select(DeviceStatus).where(DeviceStatus.user_id.in_(ids)))).scalars()}

    zero = {"entries": 0, "recorded": 0, "declined": 0, "missing": 0, "poor": 0, "failed": 0}
    counts = {u.id: dict(zero) for u, _, _ in people}
    for entry_id, so_id, draft_id in entries:
        c = counts[so_id]
        c["entries"] += 1
        found = recs.get(entry_id)
        if found:
            c["recorded"] += 1
            c["poor"] += any(quality in ("low", "none") for _, quality in found)
            c["failed"] += any(status in FAILED for status, _ in found)
        elif (so_id, draft_id) in declined:
            c["declined"] += 1
        else:
            c["missing"] += 1

    items, summary = [], {**zero, "sos": 0, "phone_problems": 0}
    for u, branch, region in people:
        c, d = counts[u.id], devices.get(u.id)
        problems = _problems(d) if d else []
        for k, v in c.items():
            summary[k] += v
        summary["sos"] += 1
        summary["phone_problems"] += bool(problems)
        if state == "attention" and not (c["missing"] or c["poor"] or c["failed"] or problems):
            continue
        items.append({"so_user_id": str(u.id), "emp_code": u.employee_code, "name": u.full_name,
                      "designation": u.designation, "branch": branch, "region": region, **c,
                      "phone_reported_at": d.reported_at.isoformat() if d else None,
                      "app_version": d.app_version if d else None, "phone_problems": problems})
    return {"date_from": date_from, "date_to": date_to, "summary": summary, "items": items}
