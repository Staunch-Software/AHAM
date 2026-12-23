"""Voice recordings of a meeting draft: consent, resumable upload, status and suggestions, retry and delete.

Only the agent who made a recording can see or change it, within their company; anyone else gets 404. Nothing here
logs or audits audio, transcripts or phone numbers. Processing happens in app.workers.recordings."""
import re
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_perm
from app.core.config import get_settings
from app.core.db import get_session
from app.models import Recording, RecordingConsent, SankalpEntry, User
from app.services.recordings.audio import sniff_container
from app.services.recordings.forms import FORMS, LANGUAGES
from app.services.recordings.pipeline import live_providers
from app.services.reference import audit
from app.services.settings import load_settings
from app.storage.base import get_storage
from app.workers.recordings import notify_recordings

router = APIRouter(tags=["recordings"])
require_agent = require_perm("entries.create")

ALLOWED_MIME = {"audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac"}
_RANGE = re.compile(r"^bytes (\d+)-(\d+)/(\d+)$")
DURATION_SLACK_MS = 2000

# what the phone shows for each server status
PHONE_STATE = {"uploading": "uploading", "queued": "transcribing", "processing": "transcribing", "ready": "ready",
               "failed": "retry_needed", "needs_action": "needs_action", "unavailable": "unavailable",
               "deleted": "deleted"}


class ConsentIn(BaseModel):
    id: uuid.UUID
    draft_id: str = Field(min_length=8, max_length=64)
    decision: Literal["agreed", "declined"]
    purpose: str = Field(min_length=3, max_length=200)
    notice_version: str = Field(min_length=1, max_length=40)
    decided_at_device: datetime


class InitiateIn(BaseModel):
    recording_id: uuid.UUID
    draft_id: str = Field(min_length=8, max_length=64)
    mode: Literal["conversation", "dictation"]
    language: str
    form_version: str
    consent_id: uuid.UUID | None = None
    mime_type: str
    size_bytes: int = Field(gt=0)
    sha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")
    duration_ms: int = Field(gt=0)
    voice_quality: Literal["good", "low", "none"] | None = None  # older apps do not send it


def _state(r: Recording) -> dict:
    out = {"recording_id": str(r.id), "draft_id": r.draft_id, "entry_id": str(r.entry_id) if r.entry_id else None,
           "status": r.status, "state": PHONE_STATE[r.status], "error_code": r.error_code, "attempts": r.attempts,
           "received_bytes": r.size_bytes if r.status != "uploading" else get_storage().part_size(str(r.id)),
           "processed_at": r.processed_at.isoformat() if r.processed_at else None,
           "suggestions": None, "transcript": None}
    if r.status == "ready":
        out["suggestions"], out["transcript"] = r.suggestions, r.transcript
    return out


async def _own(s: AsyncSession, rid: uuid.UUID, user: User, lock: bool = False) -> Recording:
    r = await s.get(Recording, rid, with_for_update=lock)
    if not r or r.company_id != user.company_id or r.so_user_id != user.id:
        raise HTTPException(404, "Not found")
    return r


@router.post("/recordings/consents")
async def record_consent(body: ConsentIn, user: User = Depends(require_agent), s: AsyncSession = Depends(get_session)):
    """The customer's answer to the notice, saved before the microphone is used (a refusal is kept too)."""
    existing = await s.get(RecordingConsent, body.id)
    if existing:
        if (existing.company_id, existing.so_user_id, existing.draft_id, existing.decision) != (
                user.company_id, user.id, body.draft_id, body.decision):
            raise HTTPException(409, "consent id already in use")
        return {"consent_id": str(existing.id), "decision": existing.decision}
    c = RecordingConsent(id=body.id, company_id=user.company_id, so_user_id=user.id, draft_id=body.draft_id,
                         decision=body.decision, purpose=body.purpose, notice_version=body.notice_version,
                         decided_at_device=body.decided_at_device)
    s.add(c)
    audit(s, user, f"recording.consent_{body.decision}", "recording_consent", c.id,
          {"draft_id": body.draft_id, "notice_version": body.notice_version})
    await s.commit()
    return {"consent_id": str(c.id), "decision": c.decision}


@router.post("/recordings/initiate")
async def initiate(body: InitiateIn, user: User = Depends(require_agent), s: AsyncSession = Depends(get_session)):
    cfg = get_settings()
    existing = await s.get(Recording, body.recording_id)
    if existing:  # a repeat by the same agent for the same audio just reports where it stands
        if (existing.company_id, existing.so_user_id, existing.sha256) != (user.company_id, user.id, body.sha256.lower()):
            raise HTTPException(409, "recording_id already in use")
        return _state(existing)
    policy = await load_settings(s, user.company_id)
    if not (policy.recording_conversation_enabled if body.mode == "conversation" else policy.recording_dictation_enabled):
        raise HTTPException(403, {"code": "recording_disabled", "message": "Recording is switched off for your company"})
    if body.language not in LANGUAGES:
        raise HTTPException(422, "Unsupported language")
    if body.form_version not in FORMS:
        raise HTTPException(422, "Unknown form version")
    if body.mime_type not in ALLOWED_MIME:
        raise HTTPException(422, "Unsupported audio type")
    if body.size_bytes > cfg.max_recording_bytes:
        raise HTTPException(413, "Recording too large")
    if body.duration_ms > cfg.recording_max_seconds * 1000 + DURATION_SLACK_MS:
        raise HTTPException(422, "Recording too long")
    if body.mode == "conversation":
        c = await s.get(RecordingConsent, body.consent_id) if body.consent_id else None
        if not c or (c.company_id, c.so_user_id, c.draft_id, c.decision) != (user.company_id, user.id, body.draft_id, "agreed"):
            raise HTTPException(422, {"code": "consent_required", "message": "The customer's consent is needed first"})
    elif body.consent_id:
        raise HTTPException(422, "Dictation has no customer consent")
    entry_id = (await s.execute(select(SankalpEntry.id).where(
        SankalpEntry.company_id == user.company_id, SankalpEntry.original_so_user_id == user.id,
        SankalpEntry.client_entry_id == body.draft_id))).scalar_one_or_none()
    r = Recording(id=body.recording_id, company_id=user.company_id, so_user_id=user.id, draft_id=body.draft_id,
                  entry_id=entry_id, mode=body.mode, language=body.language, form_version=body.form_version,
                  consent_id=body.consent_id if body.mode == "conversation" else None, mime_type=body.mime_type,
                  size_bytes=body.size_bytes, sha256=body.sha256.lower(), duration_ms=body.duration_ms, voice_quality=body.voice_quality,
                  status="uploading", attempts=0)
    s.add(r)
    audit(s, user, "recording.started", "recording", r.id,
          {"draft_id": body.draft_id, "mode": body.mode, "language": body.language, "size_bytes": body.size_bytes})
    await s.commit()
    return _state(r)


@router.put("/recordings/{rid}")
async def upload_bytes(rid: uuid.UUID, request: Request, user: User = Depends(require_agent),
                       s: AsyncSession = Depends(get_session)):
    """Raw body. Optional `Content-Range: bytes start-end/total`; the offset must equal the bytes already received."""
    r = await _own(s, rid, user)
    if r.status != "uploading":
        return _state(r)
    data = await request.body()
    offset = 0
    if cr := request.headers.get("content-range"):
        m = _RANGE.match(cr)
        if not m or int(m[3]) != r.size_bytes or int(m[2]) - int(m[1]) + 1 != len(data):
            raise HTTPException(400, "Bad Content-Range")
        offset = int(m[1])
    if offset + len(data) > r.size_bytes:
        raise HTTPException(413, "Exceeds declared size")
    try:
        get_storage().append_part(str(r.id), offset, data)
    except ValueError:
        raise HTTPException(409, detail={"message": "offset mismatch", **_state(r)})
    return _state(r)


@router.post("/recordings/{rid}/complete")
async def complete(rid: uuid.UUID, user: User = Depends(require_agent), s: AsyncSession = Depends(get_session)):
    r = await _own(s, rid, user, lock=True)
    if r.status != "uploading":
        return _state(r)
    store, key = get_storage(), str(r.id)
    if store.part_size(key) == 0:
        raise HTTPException(409, detail={"message": "no data received", **_state(r)})
    digest, size = store.part_sha256(key)
    if size != r.size_bytes:
        raise HTTPException(409, detail={"message": "incomplete upload", **_state(r)})
    if digest != r.sha256:
        store.discard_part(key)  # corrupt: the phone uploads again from byte 0
        raise HTTPException(422, "Checksum mismatch; upload discarded, please re-upload")
    kind = sniff_container(store.read_part(key)[:16])
    if kind is None or (kind == "adts") != (r.mime_type == "audio/aac"):
        store.discard_part(key)
        raise HTTPException(422, "File is not audio of the declared type")
    now = datetime.now(timezone.utc)
    r.storage_key = f"{r.company_id}/recordings/{now:%Y/%m}/{key}.{ALLOWED_MIME[r.mime_type]}"
    store.finalize(key, r.storage_key)
    providers, reason = await live_providers(s)
    if providers is None:
        r.status, r.error_code = "unavailable", reason
    else:
        r.status, r.next_attempt_at = "queued", now
    await s.commit()
    notify_recordings()
    return _state(r)


@router.get("/recordings/{rid}")
async def status(rid: uuid.UUID, user: User = Depends(require_agent), s: AsyncSession = Depends(get_session)):
    return _state(await _own(s, rid, user))


@router.post("/recordings/{rid}/retry")
async def retry(rid: uuid.UUID, user: User = Depends(require_agent), s: AsyncSession = Depends(get_session)):
    """Try again with the same recording (same id, so never a second job): only after it failed or was unavailable."""
    r = await _own(s, rid, user, lock=True)
    if r.status not in ("failed", "unavailable"):
        raise HTTPException(409, {"code": "not_retryable", **_state(r)})
    providers, reason = await live_providers(s)
    if providers is None:
        r.status, r.error_code = "unavailable", reason
    else:
        r.status, r.error_code, r.attempts = "queued", None, 0
        r.next_attempt_at, r.lease_token, r.lease_until = datetime.now(timezone.utc), None, None
    audit(s, user, "recording.retried", "recording", r.id, {"status": r.status})
    await s.commit()
    notify_recordings()
    return _state(r)


@router.delete("/recordings/{rid}", status_code=204)
async def delete(rid: uuid.UUID, user: User = Depends(require_agent), s: AsyncSession = Depends(get_session)):
    """Removes the audio, transcript and suggestions; a tombstone keeps the id from being reused. A job still
    running for it loses its lease, so its result is thrown away."""
    r = await _own(s, rid, user, lock=True)
    if r.status != "deleted":
        store = get_storage()
        if r.storage_key:
            store.delete(r.storage_key)
        store.discard_part(str(r.id))
        now = datetime.now(timezone.utc)
        r.status, r.storage_key, r.transcript, r.suggestions = "deleted", None, None, None
        r.lease_token, r.lease_until, r.deleted_at, r.audio_deleted_at = None, None, now, r.audio_deleted_at or now
        audit(s, user, "recording.deleted", "recording", r.id, {"draft_id": r.draft_id})
        await s.commit()
    return Response(status_code=204)
