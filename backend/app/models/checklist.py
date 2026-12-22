"""The loan checklist: what the company asks for, and what was recorded per entry besides the files."""
import uuid
from datetime import date, datetime

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base


class ChecklistItem(Base):
    """A company's change to the checklist: a built-in item switched off or on (only `enabled` counts then), or an
    item the company added itself (`custom`)."""

    __tablename__ = "checklist_items"
    company_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("companies.id"), primary_key=True)
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    custom: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    label: Mapped[str | None] = mapped_column(String(100))
    applies: Mapped[str | None] = mapped_column(String(12))
    per_applicant: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    category: Mapped[str | None] = mapped_column(String(50))  # the document group its files are filed under
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class EntryChecklist(Base):
    """What the SO or BM records for one entry's checklist. A blank loan type or income means: as the caller heard it."""

    __tablename__ = "entry_checklists"
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("sankalp_entries.id"), primary_key=True)
    company_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("companies.id"), index=True)
    loan_type: Mapped[str | None] = mapped_column(String(40))
    income: Mapped[str | None] = mapped_column(String(20))
    has_co_applicant: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    imd_paid_on: Mapped[date | None] = mapped_column(Date)
    imd_receipt_no: Mapped[str | None] = mapped_column(String(50))
    imd_amount: Mapped[int | None] = mapped_column(Integer)  # rupees, as it was when the payment was recorded
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
