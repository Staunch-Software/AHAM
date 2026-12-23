"""Voice recordings for a meeting entry: the customer's consent, the audio and its processing job, and the record of
the region check that switches live processing on."""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base

_ts = lambda **kw: mapped_column(DateTime(timezone=True), **kw)  # noqa: E731


class RecordingConsent(Base):
    """The customer's answer to the recording notice, captured by the agent before the microphone is used.
    A refusal is kept too (the form is then filled by hand). The id is chosen by the phone."""

    __tablename__ = "recording_consents"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    company_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("companies.id"), index=True)
    so_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    draft_id: Mapped[str] = mapped_column(String(64), index=True)
    decision: Mapped[str] = mapped_column(String(10))  # agreed | declined
    purpose: Mapped[str] = mapped_column(String(200))
    notice_version: Mapped[str] = mapped_column(String(40))
    decided_at_device: Mapped[datetime] = _ts()
    received_at: Mapped[datetime] = _ts(server_default=func.now())


class Recording(Base):
    """One audio recording of a draft (later its entry). The id is chosen by the phone and stays the same across
    uploads, retries and processing, so a repeat never makes a second job.

    status: uploading -> queued -> processing -> ready | failed (retries used up) | needs_action (audio or language
    refused) | unavailable (live processing off or not verified); deleted is a tombstone."""

    __tablename__ = "recordings"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    company_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("companies.id"), index=True)
    so_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    draft_id: Mapped[str] = mapped_column(String(64), index=True)  # becomes the entry's client_entry_id
    entry_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("sankalp_entries.id"), index=True)
    mode: Mapped[str] = mapped_column(String(20))  # conversation | dictation
    language: Mapped[str] = mapped_column(String(10))
    form_version: Mapped[str] = mapped_column(String(40))
    consent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("recording_consents.id"))
    mime_type: Mapped[str] = mapped_column(String(40))
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    sha256: Mapped[str] = mapped_column(String(64))
    duration_ms: Mapped[int] = mapped_column(Integer)
    voice_quality: Mapped[str | None] = mapped_column(String(10))  # good | low | none, judged by the phone
    storage_key: Mapped[str | None] = mapped_column(String(500))
    status: Mapped[str] = mapped_column(String(20), default="uploading", index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime | None] = _ts()
    lease_until: Mapped[datetime | None] = _ts()
    lease_token: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    error_code: Mapped[str | None] = mapped_column(String(40))
    transcript: Mapped[str | None] = mapped_column(Text)
    suggestions: Mapped[list | None] = mapped_column(JSONB)
    processing: Mapped[dict | None] = mapped_column(JSONB)  # models and locations used
    processed_at: Mapped[datetime | None] = _ts()
    audio_deleted_at: Mapped[datetime | None] = _ts()
    deleted_at: Mapped[datetime | None] = _ts()
    created_at: Mapped[datetime] = _ts(server_default=func.now())
    updated_at: Mapped[datetime] = _ts(server_default=func.now(), onupdate=func.now())


class DeviceStatus(Base):
    """What a person's phone last reported about the permissions and switches a recording needs."""

    __tablename__ = "device_status"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    company_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("companies.id"), index=True)
    mic: Mapped[bool] = mapped_column()
    location: Mapped[bool] = mapped_column()
    gps: Mapped[bool] = mapped_column()
    notifications: Mapped[bool] = mapped_column()
    battery_saver: Mapped[bool] = mapped_column()
    unrestricted: Mapped[bool] = mapped_column()
    app_version: Mapped[str] = mapped_column(String(20))
    reported_at: Mapped[datetime] = _ts(server_default=func.now())


class SpeechCheck(Base):
    """A passed region check (`python -m app.recordings_check`): live processing runs only in a location with one,
    for the same speech model, Gemini model and Gemini location."""

    __tablename__ = "speech_checks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    speech_location: Mapped[str] = mapped_column(String(40))
    speech_model: Mapped[str] = mapped_column(String(40))
    gemini_location: Mapped[str] = mapped_column(String(40))
    gemini_model: Mapped[str] = mapped_column(String(80))
    locales: Mapped[list] = mapped_column(JSONB)
    checked_at: Mapped[datetime] = _ts(server_default=func.now())
