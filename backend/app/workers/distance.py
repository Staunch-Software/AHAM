"""Background worker that works out the km from the SO's branch office to the meeting point of each entry.

Picks entries with distance_status 'pending' (set when an entry arrives with GPS, when its branch's location is set or
changed, when Correct SO moves it to another branch, and by `python -m app.backfill_distance`). With DISTANCE_PROVIDER
google it asks the Routes API for the driving distance; after MAX_ATTEMPTS failed tries, or when Google finds no route,
it keeps the straight line instead (branch_km_method 'straight'). Without a branch location: 'no_branch_location'.
Safe to run next to the API: rows are claimed with FOR UPDATE SKIP LOCKED.
"""
import asyncio
import logging

from sqlalchemy import select

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.models import Branch, SankalpEntry
from app.services.distance import RoadDistance, get_road_distance, straight_km

log = logging.getLogger("fieldsync.distance")
MAX_ATTEMPTS = 3


async def distance_once(road: RoadDistance | None, batch: int = 10) -> int:
    """Works out up to `batch` pending entries; returns how many were looked at."""
    async with SessionLocal() as s:
        rows = (await s.execute(
            select(SankalpEntry, Branch.latitude, Branch.longitude).join(Branch, Branch.id == SankalpEntry.branch_id)
            .where(SankalpEntry.distance_status == "pending").limit(batch)
            .with_for_update(of=SankalpEntry, skip_locked=True))).all()
        for e, b_lat, b_lon in rows:
            if e.latitude is None or e.longitude is None:
                e.distance_status, e.branch_km, e.branch_km_method = "no_gps", None, None
                continue
            if b_lat is None or b_lon is None:
                e.distance_status, e.branch_km, e.branch_km_method = "no_branch_location", None, None
                continue
            office, met = (float(b_lat), float(b_lon)), (float(e.latitude), float(e.longitude))
            km, method = None, "straight"
            if road is not None:
                try:
                    km = await road.road_km(office, met)
                    method = "road"
                except Exception as err:  # noqa: BLE001 - network/provider errors must never kill the worker
                    log.warning("road distance failed", extra={"error": str(err)[:200]})
                    e.distance_attempts += 1
                    if e.distance_attempts < MAX_ATTEMPTS:
                        continue  # tried again on a later round
                if km is None:
                    method = "straight"  # no route, or Google kept failing
            if km is None:
                km = straight_km(*office, *met)
            e.branch_km, e.branch_km_method, e.distance_status = round(km, 2), method, "done"
        await s.commit()
    return len(rows)


async def run_distance_worker(stop: asyncio.Event) -> None:
    if get_settings().distance_provider == "none":
        return
    road = get_road_distance()
    while not stop.is_set():
        try:
            n = await distance_once(road)
        except Exception:  # noqa: BLE001
            log.exception("distance worker iteration failed")
            n = 0
        await asyncio.sleep(0.5 if n else 5.0)
