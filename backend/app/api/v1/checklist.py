"""The loan checklist: an entry's items, and the company's list of items (add, switch off and on)."""
import uuid
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_perm
from app.api.v1.entries import get_scoped_entry
from app.core.db import get_session
from app.models import ChecklistItem, EntryChecklist, EntryDocument, User
from app.services import checklist as C
from app.services.reference import audit
from app.services.sankalp.ops import company_today, event

router = APIRouter(tags=["checklist"])

CUSTOM_GROUPS = ("kyc", "income", "property", "application", "other")


class ChecklistIn(BaseModel):
    """The whole of what is recorded by hand: a blank loan type or income follows the call."""

    model_config = ConfigDict(extra="forbid")
    loan_type: Literal[tuple(C.LOAN_TYPES)] | None = None  # type: ignore[valid-type]
    income: Literal[tuple(C.INCOMES)] | None = None  # type: ignore[valid-type]
    has_co_applicant: bool = False
    imd_paid_on: date | None = None
    imd_receipt_no: str | None = Field(None, max_length=50)

    @model_validator(mode="after")
    def _imd(self):
        self.imd_receipt_no = (self.imd_receipt_no or "").strip() or None
        if bool(self.imd_paid_on) != bool(self.imd_receipt_no):
            raise ValueError("For the IMD, give both the date paid and the receipt number")
        return self


@router.get("/entries/{entry_id}/checklist")
async def get_checklist(entry_id: uuid.UUID, user: User = Depends(require_perm("documents.view")),
                        s: AsyncSession = Depends(get_session)):
    return await C.entry_checklist(s, await get_scoped_entry(s, user, entry_id))


@router.put("/entries/{entry_id}/checklist")
async def put_checklist(entry_id: uuid.UUID, body: ChecklistIn, user: User = Depends(require_perm("documents.manage")),
                        s: AsyncSession = Depends(get_session)):
    e = await get_scoped_entry(s, user, entry_id)
    if body.imd_paid_on and body.imd_paid_on > await company_today(s, e.company_id):
        raise HTTPException(422, "The IMD date cannot be in the future")
    row = await s.get(EntryChecklist, e.id)
    if row is None:
        row = EntryChecklist(entry_id=e.id, company_id=e.company_id)
        s.add(row)
    newly_paid = body.imd_paid_on and (row.imd_paid_on, row.imd_receipt_no) != (body.imd_paid_on, body.imd_receipt_no)
    for k, v in body.model_dump().items():
        setattr(row, k, v)
    row.updated_by = user.id
    if newly_paid or not body.imd_paid_on:
        await s.flush()
        row.imd_amount = None
        if body.imd_paid_on:
            loan = (await C.entry_checklist(s, e))["loan_type"]
            if not loan:
                raise HTTPException(422, "Choose the loan type first: the IMD amount depends on it")
            row.imd_amount = C.imd_due(loan)
    event(s, e, "checklist", user.id, **body.model_dump(mode="json"))
    await s.commit()
    return await C.entry_checklist(s, e)


# ---------------------------------------------------------------- the company's items
class ItemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(min_length=1, max_length=100)
    applies: Literal[tuple(C.APPLIES)] = "all"  # type: ignore[valid-type]
    per_applicant: bool = False
    category: Literal[CUSTOM_GROUPS] = "other"


class ItemPatch(BaseModel):
    """What to change; anything left out stays."""

    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    label: str | None = Field(None, max_length=100)
    applies: Literal[tuple(C.APPLIES)] | None = None  # type: ignore[valid-type]
    per_applicant: bool | None = None


async def _items(s: AsyncSession, company_id: uuid.UUID) -> dict:
    return {"items": [C.item_dict(i) for i in await C.company_items(s, company_id)],
            "applies": [{"key": k, "label": v[0]} for k, v in C.APPLIES.items()]}


@router.get("/checklist-items")
async def list_items(user: User = Depends(require_perm("settings.manage")), s: AsyncSession = Depends(get_session)):
    return await _items(s, user.company_id)


@router.post("/checklist-items", status_code=201)
async def add_item(body: ItemIn, user: User = Depends(require_perm("settings.manage")),
                   s: AsyncSession = Depends(get_session)):
    label = " ".join(body.label.split())
    if not label:
        raise HTTPException(422, "Type the name of the item")
    taken = {name.casefold() for i in await C.company_items(s, user.company_id) for name in (i.label, *i.types)}
    if label.casefold() in taken:
        raise HTTPException(409, f"'{label}' is already on the checklist")
    key = f"c_{uuid.uuid4().hex[:12]}"
    s.add(ChecklistItem(company_id=user.company_id, key=key, custom=True, label=label, applies=body.applies,
                        per_applicant=body.per_applicant, category=body.category))
    audit(s, user, "checklist.add", "checklist_item", key, {"key": key, "label": label, "applies": body.applies})
    await s.commit()
    return await _items(s, user.company_id)


@router.patch("/checklist-items/{key}")
async def change_item(key: str, body: ItemPatch, user: User = Depends(require_perm("settings.manage")),
                      s: AsyncSession = Depends(get_session)):
    """Edits an item (name, which loans, each applicant) or switches it off and on."""
    items = await C.company_items(s, user.company_id)
    item = next((i for i in items if i.key == key), None)
    if item is None:
        raise HTTPException(404, "Not found")
    row = await s.get(ChecklistItem, (user.company_id, key))
    if row is None:
        row = ChecklistItem(company_id=user.company_id, key=key)
        s.add(row)
    if body.enabled is not None:
        row.enabled = body.enabled
    if any(v is not None for v in (body.label, body.applies, body.per_applicant)):
        label = item.label if body.label is None else " ".join(body.label.split())
        if not label:
            raise HTTPException(422, "Type the name of the item")
        taken = {name.casefold() for i in items if i.key != key for name in (i.label, *i.types)}
        if label.casefold() in taken:
            raise HTTPException(409, f"'{label}' is already on the checklist")
        per_applicant = item.per_applicant if body.per_applicant is None else body.per_applicant
        if per_applicant and item.category is None:
            raise HTTPException(422, "The IMD is paid once for the loan, not by each applicant")
        if item.custom and label != item.label:
            # an added item's files are filed under its name: rename them too, so they still count
            await s.execute(update(EntryDocument).where(EntryDocument.company_id == user.company_id,
                                                        func.lower(EntryDocument.sub_type) == item.label.lower())
                            .values(sub_type=label))
        row.label, row.applies, row.per_applicant = label, body.applies or item.applies, per_applicant
    audit(s, user, "checklist.change", "checklist_item", key, {"key": key, **body.model_dump(exclude_none=True)})
    await s.commit()
    return await _items(s, user.company_id)
