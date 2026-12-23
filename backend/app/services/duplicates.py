"""The same mobile number entered again.

"Same entry" means the same mobile number, whoever made it. With the company setting on, no SO can enter a number again
until the chosen number of days or months after its latest accepted entry; with it off, a repeat is saved. A number
that already has a TCS ID (or TCS lead ID) is refused whatever the setting, unless the admin accepts it. Either way
an accepted repeat is linked to the earlier entry (SankalpEntry.repeat_of_id) so the admin can check it.
"""
import calendar
import uuid
from datetime import date, timedelta

from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import LeadCard, SankalpEntry, User
from app.services.sankalp.views import current_status
from app.services.settings import SankalpSettings


def available_on(entry_date: date, period: int, unit: str) -> date:
    """The first day the number may be entered again. A month ends on the same day number, or the month's last day."""
    if unit == "days":
        return entry_date + timedelta(days=period)
    y, m = divmod(entry_date.month - 1 + period, 12)
    year, month = entry_date.year + y, m + 1
    return date(year, month, min(entry_date.day, calendar.monthrange(year, month)[1]))


async def lock_phone(s: AsyncSession, company_id: uuid.UUID, phone: str) -> None:
    """Two people saving one number at the same moment are checked one after the other."""
    await s.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": f"phone:{company_id}:{phone}"})


async def latest_entry(s: AsyncSession, company_id: uuid.UUID, phone: str,
                       exclude_id: uuid.UUID | None = None) -> SankalpEntry | None:
    stmt = select(SankalpEntry).where(SankalpEntry.company_id == company_id, SankalpEntry.phone == phone)
    if exclude_id:
        stmt = stmt.where(SankalpEntry.id != exclude_id)
    return (await s.execute(stmt.order_by(SankalpEntry.entry_date.desc(), SankalpEntry.submitted_at_device.desc())
                            .limit(1))).scalar_one_or_none()


async def describe(s: AsyncSession, e: SankalpEntry) -> dict:
    """What is told about an earlier entry: its ID, who made it, when, and where it stands now."""
    so_name = (await s.execute(select(User.full_name).where(User.id == e.so_user_id))).scalar_one_or_none()
    lead_id = (await s.execute(select(LeadCard.lead_id).where(LeadCard.entry_id == e.id))).scalars().first()
    status = current_status(e) or "Pending"
    if lead_id:
        status = f"{status} · TCS lead ID {lead_id}"
    elif e.tcs_id:
        status = f"{status} · logged in, TCS ID {e.tcs_id}"
    return {"id": str(e.id), "entry_code": e.entry_code, "so_name": so_name, "entry_date": str(e.entry_date),
            "status": status}


async def tcs_note(s: AsyncSession, company_id: uuid.UUID, phone: str,
                   exclude_id: uuid.UUID | None = None) -> str | None:
    """Says that a TCS ID already exists for the number, on any of its entries (not only the latest one)."""
    stmt = (select(SankalpEntry.entry_code, SankalpEntry.tcs_id, LeadCard.lead_id)
            .outerjoin(LeadCard, LeadCard.entry_id == SankalpEntry.id)
            .where(SankalpEntry.company_id == company_id, SankalpEntry.phone == phone,
                   or_(SankalpEntry.tcs_id.is_not(None), LeadCard.lead_id.is_not(None))))
    if exclude_id:
        stmt = stmt.where(SankalpEntry.id != exclude_id)
    # a logged-in TCS ID before a lead ID, then the earliest entry
    row = (await s.execute(stmt.order_by(SankalpEntry.tcs_id.is_(None), SankalpEntry.entry_date,
                                         SankalpEntry.submitted_at_device).limit(1))).first()
    if not row:
        return None
    code, tcs_id, lead_id = row
    what = f"TCS ID {tcs_id}" if tcs_id else f"TCS lead ID {lead_id}"
    return f"A TCS ID is already created for this mobile number: {what} (entry {code})."


async def check(s: AsyncSession, cfg: SankalpSettings, company_id: uuid.UUID, phone: str, on: date,
                exclude_id: uuid.UUID | None = None) -> dict | None:
    """None for a new number. Otherwise the earlier entry, with `blocked` and the message for the person saving."""
    e = await latest_entry(s, company_id, phone, exclude_id)
    if not e:
        return None
    info = await describe(s, e)
    until = None
    if cfg.duplicate_mobile_block_enabled:
        until = available_on(e.entry_date, cfg.duplicate_mobile_block_period, cfg.duplicate_mobile_block_unit)
    note = await tcs_note(s, company_id, phone, exclude_id)
    blocked = bool(note) or (until is not None and on < until)
    made = f"{info['so_name']} entered it on {e.entry_date:%d %b %Y} (entry {e.entry_code})"
    if note:
        message = f"This mobile number cannot be added. {note}"
    elif blocked:
        message = f"This mobile number cannot be added: {made}. It can be entered again from {until:%d %b %Y}."
    else:
        message = f"This mobile number already exists: {made}. Its status: {info['status']}."
    return {**info, "code": "duplicate_mobile", "blocked": blocked,
            "available_on": str(until) if blocked and not note else None, "message": message}
