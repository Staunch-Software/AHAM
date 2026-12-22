import uuid
from datetime import datetime
from sqlalchemy import BigInteger, DateTime, Float, ForeignKey, String, Text, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.core.db import Base

_ts = lambda **kw: mapped_column(DateTime(timezone=True), **kw)


class EntryDocument(Base):
    """An attached document or scanned certificate for a Sankalp entry (KYC, income, property, etc.)."""

    __tablename__ = "entry_documents"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("companies.id"), index=True)
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("sankalp_entries.id"), index=True)
    uploaded_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    category: Mapped[str] = mapped_column(String(50))  # kyc, income, property, application, other
    sub_type: Mapped[str | None] = mapped_column(String(100))  # aadhaar, pan, payslip, sale_deed, etc.
    file_name: Mapped[str] = mapped_column(String(255))
    mime_type: Mapped[str] = mapped_column(String(100))
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    storage_key: Mapped[str] = mapped_column(String(500))
    notes: Mapped[str | None] = mapped_column(Text)
    applicant: Mapped[str] = mapped_column(String(12), default="applicant", server_default="applicant")  # | co_applicant
    created_at: Mapped[datetime] = _ts(server_default=func.now())

    # Set by app.services.document_text, best-effort, after the file is stored. Null until OCR has run,
    # or forever for a mime type OCR doesn't apply to.
    ocr_text: Mapped[str | None] = mapped_column(Text)
    ocr_engine: Mapped[str | None] = mapped_column(String(30))
    ocr_confidence: Mapped[float | None] = mapped_column(Float)
    ocr_processed_at: Mapped[datetime | None] = _ts()
    summary: Mapped[str | None] = mapped_column(Text)
