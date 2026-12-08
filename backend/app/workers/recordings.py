"""Background job for voice recordings: transcription, suggestions and audio retention.

Durable and safe to run next to the API:
- A job is the recording row itself (one per recording id, so a repeat never makes a second job).
- Rows are claimed with FOR UPDATE SKIP LOCKED and given a lease (`lease_until`, a fresh `lease_token`); the claim
  is committed before any Google call, so no row lock is held over the network.
- A row whose lease ran out (the server stopped mid-job) is claimed again; every claim counts as an attempt, so a
  recording that keeps crashing the job ends as "failed" instead of looping for ever.
- A result is saved only if the row still holds the same lease token and was not deleted, so a stale or duplicate
  job can never overwrite anything.
- Nothing here writes to an entry: a result that arrives after the entry was submitted only stays on the recording.
"""
import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, or_, select

from app.core.db import SessionLocal
from app.models import Recording
from app.services.recordings.pipeline import Providers, live_providers, process_audio
from app.services.recordings.speech import ProviderError
from app.services.settings import load_settings
from app.storage.base import get_storage

log = logging.getLogger("fieldsync.recordings")
MAX_ATTEMPTS = 5
LEASE = timedelta(minutes=15)
RETENTION_EVERY = timedelta(minutes=10)
wakeup = asyncio.Event()


def notify_recordings() -> None:
    wakeup.set()


def backoff(attempts: int) -> timedelta:
    return timedelta(seconds=min(30 * 2 ** max(0, attempts - 1), 1800))


@dataclass
class Job:
    id: uuid.UUID
    token: uuid.UUID
    storage_key: str
    mime_type: str
    language: str
    form_version: str


async def _claim(now: datetime, batch: int, company_id: uuid.UUID | None) -> list[Job]:
    async with SessionLocal() as s:
        due = or_(
            and_(Recording.status == "queued", or_(Recording.next_attempt_at.is_(None), Recording.next_attempt_at <= now)),
            and_(Recording.status == "processing", Recording.lease_until < now),  # the server stopped mid-job
        )
        q = select(Recording).where(due).order_by(Recording.created_at).limit(batch).with_for_update(skip_locked=True)
        if company_id:
            q = q.where(Recording.company_id == company_id)
        jobs = []
        for r in (await s.execute(q)).scalars().all():
            if r.attempts >= MAX_ATTEMPTS:
                r.status, r.error_code, r.lease_token, r.lease_until = "failed", r.error_code or "too_many_attempts", None, None
                continue
            r.status, r.attempts = "processing", r.attempts + 1
            r.lease_token, r.lease_until = uuid.uuid4(), now + LEASE
            jobs.append(Job(r.id, r.lease_token, r.storage_key, r.mime_type, r.language, r.form_version))
        await s.commit()
        return jobs


async def _finish(job: Job, **values) -> bool:
    """Saves the outcome only if this job still holds the lease (not deleted, not taken over by another run)."""
    async with SessionLocal() as s:
        r = await s.get(Recording, job.id, with_for_update=True)
        if not r or r.status != "processing" or r.lease_token != job.token:
            return False
        for k, v in values.items():
            setattr(r, k, v)
        r.lease_token, r.lease_until = None, None
        await s.commit()
        return True


async def _run(job: Job, providers: Providers, now: datetime) -> str:
    suffix = "." + job.storage_key.rsplit(".", 1)[-1]
    try:
        data = await asyncio.to_thread(get_storage().read, job.storage_key)
        result = await asyncio.to_thread(process_audio, data, suffix, job.language, job.form_version, providers)
    except ProviderError as e:
        if e.kind == "retry":
            async with SessionLocal() as s:
                attempts = (await s.get(Recording, job.id)).attempts
            if attempts >= MAX_ATTEMPTS:
                await _finish(job, status="failed", error_code=e.code)
                return "failed"
            await _finish(job, status="queued", error_code=e.code, next_attempt_at=now + backoff(attempts))
            return "queued"
        status = "needs_action" if e.kind == "action" else "unavailable"
        await _finish(job, status=status, error_code=e.code)
        return status
    except FileNotFoundError:
        await _finish(job, status="needs_action", error_code="audio_missing")
        return "needs_action"
    await _finish(job, status="ready", error_code=None, transcript=result.transcript, suggestions=result.suggestions,
                  processing=providers.info(), processed_at=datetime.now(timezone.utc))
    return "ready"


async def recordings_once(providers: Providers | None = None, *, use_live: bool = True, batch: int = 3,
                          company_id: uuid.UUID | None = None, now: datetime | None = None) -> list[str]:
    """Claims and processes due recordings; returns each outcome. Tests pass fake providers (use_live=False);
    the worker asks live_providers, and with live processing off every claimed recording becomes 'unavailable'."""
    now = now or datetime.now(timezone.utc)
    reason = None
    if providers is None and use_live:
        async with SessionLocal() as s:
            providers, reason = await live_providers(s)
    jobs = await _claim(now, batch, company_id)
    outcomes = []
    for job in jobs:
        if providers is None:
            await _finish(job, status="unavailable", error_code=reason or "not_configured")
            outcomes.append("unavailable")
            continue
        try:
            outcomes.append(await _run(job, providers, now))
        except Exception as e:  # noqa: BLE001 - one bad recording must never stop the others
            log.error("recording job failed", extra={"recording_id": str(job.id), "error": type(e).__name__})
            await _finish(job, status="queued", error_code="internal_error", next_attempt_at=now + backoff(MAX_ATTEMPTS))
            outcomes.append("queued")
    return outcomes


async def purge_audio_once(now: datetime | None = None, company_id: uuid.UUID | None = None) -> int:
    """Deletes stored audio older than each company's retention setting (the transcript and suggestions stay)."""
    now = now or datetime.now(timezone.utc)
    deleted = 0
    async with SessionLocal() as s:
        q = select(Recording.company_id).where(Recording.storage_key.is_not(None)).distinct()
        if company_id:
            q = q.where(Recording.company_id == company_id)
        for co in (await s.execute(q)).scalars().all():
            days = (await load_settings(s, co)).recording_audio_retention_days
            rows = (await s.execute(select(Recording).where(
                Recording.company_id == co, Recording.storage_key.is_not(None), Recording.status != "processing",
                Recording.created_at < now - timedelta(days=days)).with_for_update(skip_locked=True))).scalars().all()
            for r in rows:
                get_storage().delete(r.storage_key)
                r.storage_key, r.audio_deleted_at = None, now
                deleted += 1
        await s.commit()
    return deleted


async def run_recordings_worker(stop: asyncio.Event) -> None:
    last_purge = datetime.min.replace(tzinfo=timezone.utc)
    while not stop.is_set():
        n = 0
        try:
            n = len(await recordings_once())
            if datetime.now(timezone.utc) - last_purge > RETENTION_EVERY:
                await purge_audio_once()
                last_purge = datetime.now(timezone.utc)
        except Exception as e:  # noqa: BLE001
            log.error("recordings worker iteration failed", extra={"error": type(e).__name__})
        if n:
            continue
        wakeup.clear()
        try:
            await asyncio.wait_for(wakeup.wait(), timeout=5.0)
        except asyncio.TimeoutError:
            pass
