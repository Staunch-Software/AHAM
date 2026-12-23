import logging
import time
import uuid

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

import asyncio
import re
from contextlib import asynccontextmanager

from app.api.deps import scope_guard
from app.api.v1 import (auth, branch, calling, checklist, documents, duplicates, entries, entry_documents, events, exports, imports, irr,
                        org, recording_report, recordings, reference, reports, so_progress, uploads)
from app.core.config import get_settings
from app.core.db import engine
from app.core.logging import configure_logging
from app.workers.daily import run_daily_worker
from app.workers.distance import run_distance_worker
from app.workers.geocode import run_geocode_worker
from app.workers.outbox import run_worker
from app.workers.recordings import run_recordings_worker

configure_logging()
log = logging.getLogger("fieldsync")
settings = get_settings()

@asynccontextmanager
async def lifespan(_: FastAPI):
    stop = asyncio.Event()
    tasks = [asyncio.create_task(run_worker(stop)), asyncio.create_task(run_geocode_worker(stop)),
             asyncio.create_task(run_daily_worker(stop)), asyncio.create_task(run_recordings_worker(stop)),
             asyncio.create_task(run_distance_worker(stop))]
    yield
    stop.set()
    for t in tasks:
        t.cancel()


app = FastAPI(title="AHAM Sankalp API", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Correlation-ID"],
)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    """422 with only which field failed and why. FastAPI's default also echoes the value that was sent ("input",
    "ctx"): a body that is not JSON comes back whole, so a token or password pasted into a request would appear in
    the error reply and in any proxy or monitoring log that keeps it (security scan 3, V-03)."""
    return JSONResponse({"detail": [{k: e[k] for k in ("type", "loc", "msg") if k in e} for e in exc.errors()]},
                        status_code=422)


MAX_JSON_BODY = 1024 * 1024
IMPORT_BODY = 11 * 1024 * 1024  # roster, attendance, login register, bulk entries and IRR register files (10 MB + form overhead)
IMPORT_PATHS = ("/api/v1/imports/", "/api/v1/irr/disbursements")
# an Excel export posts the rows on screen: allow a large table
EXPORT_BODY = 20 * 1024 * 1024
# attached documents (a phone photo, a scanned multi-page PDF): the upload limit, plus room for the multipart form
DOCUMENT_UPLOAD_PATH = re.compile(r"^/api/v1/entries/[^/]+/documents(/raw)?/?$")
MULTIPART_OVERHEAD = 256 * 1024


@app.middleware("http")
async def limit_body_size(request: Request, call_next):
    """Reject oversized requests up front (Content-Length). Photo chunks get the upload limit; the
    upload handler additionally refuses bytes beyond the size declared at initiate."""
    declared = request.headers.get("content-length")
    path = request.url.path
    is_upload = request.method == "PUT" and path.startswith("/api/v1/uploads/")
    is_recording = request.method == "PUT" and path.startswith("/api/v1/recordings/")
    is_document = request.method == "POST" and DOCUMENT_UPLOAD_PATH.match(path) is not None
    limit = settings.max_upload_bytes + MULTIPART_OVERHEAD if is_document else settings.max_upload_bytes if is_upload else settings.max_recording_bytes if is_recording else (
        IMPORT_BODY if path.startswith(IMPORT_PATHS) else EXPORT_BODY if path == "/api/v1/exports/xlsx" else MAX_JSON_BODY)
    if declared and declared.isdigit() and int(declared) > limit:
        if is_document:
            mb = settings.max_upload_bytes // (1024 * 1024)
            return JSONResponse({"detail": f"The file is larger than {mb} MB. Upload fewer pages at a time"}, status_code=413)
        return JSONResponse({"detail": "Request body too large"}, status_code=413)
    return await call_next(request)


@app.middleware("http")
async def correlation_and_timing(request: Request, call_next):
    cid = request.headers.get("X-Correlation-ID") or str(uuid.uuid4())
    start = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        log.exception("unhandled error", extra={"correlation_id": cid, "path": request.url.path})
        return JSONResponse({"detail": "Internal server error", "correlation_id": cid}, status_code=500)
    ms = (time.perf_counter() - start) * 1000
    response.headers["X-Correlation-ID"] = cid
    # API answers hold personal and business data: never kept by the browser, a proxy or a shared computer's cache
    # (an endpoint that sets its own Cache-Control keeps it).
    if request.url.path.startswith("/api/") and "cache-control" not in response.headers:
        response.headers["Cache-Control"] = "no-store"
    log.info(
        "request",
        extra={
            "correlation_id": cid,
            "method": request.method,
            "path": request.url.path,
            "status": response.status_code,
            "duration_ms": round(ms, 1),
        },
    )
    return response


@app.get("/health", tags=["ops"])
async def health():
    return {"status": "ok"}


@app.get("/ready", tags=["ops"])
async def ready():
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception:
        return JSONResponse({"status": "unavailable"}, status_code=503)
    return {"status": "ready"}


for r in (auth.router, org.router, reference.router, imports.router, uploads.router, duplicates.router, entries.router, calling.router,
          branch.router, reports.router, events.router, irr.router, exports.router, documents.router,
          entry_documents.router, recordings.router, checklist.router,
              recording_report.router, so_progress.router):
    app.include_router(r, prefix="/api/v1", dependencies=[Depends(scope_guard)])
