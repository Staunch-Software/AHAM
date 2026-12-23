"""One Sales Officer's work over a few days, for the branch manager and management: targets and attendance per day,
what became of the entries, voice recordings, the phone's state and the latest entries. The counting rules are those
of the daily compliance and the recording report, so the numbers agree."""
import uuid
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_perm
from app.api.v1.entries import entry_row
from app.api.v1.recording_report import MAX_DAYS, recording_report
from app.api.v1.reports import compliance_rows
from app.core.db import get_session
from app.models import Branch, Holiday, Region, SankalpEntry, User
from app.services.sankalp import rules as R
from app.services.sankalp.ops import company_today
from app.services.scope import entry_scope, user_scope

router = APIRouter(tags=["reports"])
RECENT = 20


@router.get("/team/{so_user_id}/progress")
async def so_progress(so_user_id: uuid.UUID, date_from: date | None = None, date_to: date | None = None,
                      user: User = Depends(require_perm("compliance.read")), s: AsyncSession = Depends(get_session)):
    """Default: the last 7 days. Someone outside the signed-in user's scope is "not found"."""
    today = await company_today(s, user.company_id)
    date_to = min(date_to or today, today)
    date_from = date_from or date_to - timedelta(days=6)
    if date_to < date_from or (date_to - date_from).days >= MAX_DAYS:
        raise HTTPException(422, f"Choose up to {MAX_DAYS} days")
    found = (await s.execute(
        select(User, Branch.name, Region.name).outerjoin(Branch, Branch.id == User.branch_id)
        .outerjoin(Region, Region.id == Branch.region_id)
        .where(await user_scope(s, user), User.id == so_user_id, User.role == "sales_officer"))).first()
    if not found:
        raise HTTPException(404, "Not found")
    so, branch, region = found

    mine = [await entry_scope(s, user), SankalpEntry.so_user_id == so.id,
            SankalpEntry.count_date >= date_from, SankalpEntry.count_date <= date_to]
    keys = ["entries", "lead_prospect", "validated", "logged_in", "sankalp_success", "awaiting_call", "open_actions"]
    totals = (await s.execute(select(
        func.count(),
        func.count().filter(SankalpEntry.category.in_(R.LEAD_CATEGORIES)),
        func.count().filter(SankalpEntry.customer_validated),
        func.count().filter(SankalpEntry.lead_outcome == R.LOGGED_IN),
        func.count().filter(SankalpEntry.sankalp_success),
        func.count().filter(SankalpEntry.selection_status == R.ALLOCATE, SankalpEntry.status.is_(None)),
        func.count().filter(SankalpEntry.so_action.is_not(None)),
    ).where(*mine))).one()
    times = {d: (first, last) for d, first, last in (await s.execute(
        select(SankalpEntry.count_date, func.min(SankalpEntry.submitted_at_device),
               func.max(SankalpEntry.submitted_at_device)).where(*mine).group_by(SankalpEntry.count_date))).all()}
    holidays = set((await s.execute(select(Holiday.day).where(
        Holiday.company_id == user.company_id, Holiday.day >= date_from, Holiday.day <= date_to))).scalars().all())

    days = []
    day = date_to
    while day >= date_from:  # newest first
        data = await compliance_rows(s, user, day, so_user_id=so.id)
        row = data["items"][0] if data["items"] else None
        first, last = times.get(day, (None, None))
        days.append({
            "day": day, "off": day.weekday() == 6 or day in holidays,
            "state": row["state"] if row else "left", "attendance": row["attendance"] if row else None,
            "entries": row["entries"] if row else 0, "lead_prospect": row["lead_prospect"] if row else 0,
            "entry_target": data["entry_target"], "lead_target": data["lead_target"],
            "met_target": bool(row and row["met_target"]), "met_lead_target": bool(row and row["met_lead_target"]),
            "first_entry_at": first, "last_entry_at": last,
        })
        day -= timedelta(days=1)
    working = [d for d in days if not d["off"] and d["state"] not in ("absent", "N/A", "left")]

    report = await recording_report(date_from=date_from, date_to=date_to, branch_id=None, region_id=None,
                                    q=so.employee_code, state="all", user=user, s=s)
    recording = next((r for r in report["items"] if r["so_user_id"] == str(so.id)), None)

    recent = (await s.execute(
        select(SankalpEntry, User, Branch, Region).join(User, User.id == SankalpEntry.so_user_id)
        .join(Branch, Branch.id == SankalpEntry.branch_id).outerjoin(Region, Region.id == Branch.region_id)
        .where(*mine).order_by(SankalpEntry.submitted_at_device.desc()).limit(RECENT))).all()
    return {
        "officer": {"id": str(so.id), "emp_code": so.employee_code, "name": so.full_name,
                    "designation": so.designation, "branch": branch, "region": region, "spoke": so.spoke,
                    "joining_date": so.joining_date, "exit_date": so.exit_date, "status": so.status},
        "date_from": date_from, "date_to": date_to,
        "totals": dict(zip(keys, totals)),
        "targets": {"working_days": len(working), "met_days": sum(d["met_target"] for d in working),
                    "met_lead_days": sum(d["met_lead_target"] for d in working)},
        "recording": recording, "days": days, "entries": [entry_row(*r) for r in recent],
    }
