"""Queue entries for the km from their branch office to the meeting point (once, after the branch locations are entered).

    python -m app.backfill_distance          # entries with GPS that have no km yet (or had no branch location)
    python -m app.backfill_distance --all    # every entry with GPS again, e.g. after switching DISTANCE_PROVIDER to google

The running API's background worker then works them out (one Google Routes request per entry with
DISTANCE_PROVIDER=google). GPS and branch locations are never changed.
"""
import asyncio
import sys

from sqlalchemy import or_, update

from app.core.db import SessionLocal
from app.models import SankalpEntry


async def main(all_entries: bool) -> None:
    q = update(SankalpEntry).where(SankalpEntry.latitude.is_not(None), SankalpEntry.longitude.is_not(None))
    if not all_entries:
        q = q.where(or_(SankalpEntry.distance_status.is_(None),
                        SankalpEntry.distance_status.in_(("no_branch_location", "failed", "off"))))
    async with SessionLocal() as s:
        r = await s.execute(q.values(distance_status="pending", distance_attempts=0))
        await s.commit()
    print(f"Queued {r.rowcount} entries for the km from their branch office.")


if __name__ == "__main__":
    asyncio.run(main("--all" in sys.argv[1:]))
