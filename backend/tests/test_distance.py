"""Km from the SO's branch office to the meeting point: straight line, Google Routes client, worker. Made-up places."""
import json

import httpx
import pytest

from app.core.config import Settings
from app.security.jwt_keys import new_private_key
from app.services import distance
from app.services.distance import GoogleRoutes, distance_status_for_api, straight_km
from app.workers.distance import MAX_ATTEMPTS, distance_once
from tests.conftest import as_, make_entry

OFFICE = (16.45, 80.55)  # the branch office; entries are made at 16.5, 80.6 (conftest.entry_body)


def test_straight_line_km():
    assert straight_km(16.5, 80.6, 16.5, 80.6) == 0
    assert 7.6 < straight_km(*OFFICE, 16.5, 80.6) < 7.8  # about 7.7 km
    assert 289 < straight_km(13.0827, 80.2707, 12.9716, 77.5946) < 292  # Chennai to Bengaluru, about 290 km


async def test_google_routes_asks_only_for_the_driving_distance():
    seen = {}

    def answer(req: httpx.Request) -> httpx.Response:
        seen.update(url=str(req.url), headers=dict(req.headers), body=json.loads(req.content))
        return httpx.Response(200, json={"routes": [{"distanceMeters": 12345}]})

    g = GoogleRoutes("test-key", httpx.AsyncClient(transport=httpx.MockTransport(answer)))
    assert await g.road_km(OFFICE, (16.5, 80.6)) == pytest.approx(12.345)
    assert seen["url"] == GoogleRoutes.URL
    assert seen["headers"]["x-goog-fieldmask"] == "routes.distanceMeters"  # Compute Routes Essentials
    assert seen["headers"]["x-goog-api-key"] == "test-key" and "key=" not in seen["url"]  # the key never in the URL
    assert seen["body"]["travelMode"] == "DRIVE" and seen["body"]["routingPreference"] == "TRAFFIC_UNAWARE"
    assert seen["body"]["origin"]["location"]["latLng"] == {"latitude": 16.45, "longitude": 80.55}

    no_route = GoogleRoutes("k", httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={}))))
    assert await no_route.road_km(OFFICE, (0.0, 0.0)) is None
    refused = GoogleRoutes("k", httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(
        403, json={"error": {"status": "PERMISSION_DENIED", "message": "Routes API has not been used in project"}}))))
    with pytest.raises(RuntimeError, match="PERMISSION_DENIED"):
        await refused.road_km(OFFICE, (16.5, 80.6))


def test_google_needs_a_key():
    key = new_private_key()
    with pytest.raises(ValueError, match="DISTANCE_PROVIDER=google requires GOOGLE_MAPS_API_KEY"):
        Settings(_env_file=None, jwt_private_key=key, distance_provider="google", google_maps_api_key="")
    with pytest.raises(ValueError, match="google, straight or none"):
        Settings(_env_file=None, jwt_private_key=key, distance_provider="osm")


class FakeRoad:
    def __init__(self, km=None, fail=False):
        self.km, self.fail, self.calls = km, fail, 0

    async def road_km(self, origin, destination):
        self.calls += 1
        if self.fail:
            raise httpx.ConnectError("offline")
        return self.km


async def set_office(client, tenant, admin, lat, lng, expect=200):
    r = await client.patch(f"/api/v1/branches/{tenant['b1']}", headers=admin, json={"latitude": lat, "longitude": lng})
    assert r.status_code == expect, r.text
    return r


async def test_worker_road_km_then_straight_line_fallback_and_branch_moves(client, tenant_a):
    so, bm, admin = [await as_(client, tenant_a, k) for k in ("so1", "bm1", "admin")]
    eid = (await make_entry(client, so))["id"]
    no_gps = (await make_entry(client, so, location={"status": "timeout"}))["id"]
    km = lambda: client.get(f"/api/v1/entries/{eid}", headers=bm)  # noqa: E731

    # the branch office has no location yet: the entry says so
    await distance_once(FakeRoad(km=12.3), batch=1000)
    d = (await km()).json()
    assert (d["branch_km"], d["distance_status"]) == (None, "no_branch_location")
    assert (await client.get(f"/api/v1/entries/{no_gps}", headers=bm)).json()["distance_status"] == "no_gps"

    # a location needs both numbers; setting it queues every entry of the branch with GPS
    await set_office(client, tenant_a, admin, 16.45, None, expect=422)
    await set_office(client, tenant_a, admin, *OFFICE)
    assert (await km()).json()["distance_status"] == "pending"
    road = FakeRoad(km=12.345)
    await distance_once(road, batch=1000)
    d = (await km()).json()
    assert (d["branch_km"], d["branch_km_method"], d["distance_status"]) == (12.35, "road", "done")
    assert (await client.get(f"/api/v1/entries/{no_gps}", headers=bm)).json()["distance_status"] == "no_gps"
    calls = road.calls
    await distance_once(road, batch=1000)
    assert road.calls == calls  # done entries are not asked for again

    # the same location saved again: nothing re-queued; moved: worked out again, Google down -> straight line
    await set_office(client, tenant_a, admin, *OFFICE)
    assert (await km()).json()["distance_status"] == "done"
    await set_office(client, tenant_a, admin, 16.40, 80.50)
    down = FakeRoad(fail=True)
    for i in range(MAX_ATTEMPTS):
        await distance_once(down, batch=1000)
        assert (await km()).json()["distance_status"] == ("done" if i == MAX_ATTEMPTS - 1 else "pending")
    d = (await km()).json()
    assert d["branch_km_method"] == "straight" and d["branch_km"] == pytest.approx(straight_km(16.40, 80.50, 16.5, 80.6), abs=0.01)

    # no route found (a point Google cannot drive to): the straight line at once
    e2 = (await make_entry(client, so))["id"]
    await distance_once(FakeRoad(km=None), batch=1000)
    d2 = (await client.get(f"/api/v1/entries/{e2}", headers=bm)).json()
    assert d2["branch_km_method"] == "straight" and d2["distance_status"] == "done"

    # DISTANCE_PROVIDER=straight (no Google at all): straight line, never a request
    e3 = (await make_entry(client, so))["id"]
    await distance_once(None, batch=1000)
    d3 = (await client.get(f"/api/v1/entries/{e3}", headers=bm)).json()
    assert d3["branch_km_method"] == "straight" and d3["branch_km"] == pytest.approx(straight_km(16.40, 80.50, 16.5, 80.6), abs=0.01)


async def test_correct_so_to_another_branch_queues_the_km_again(client, tenant_a):
    so, bm, admin = [await as_(client, tenant_a, k) for k in ("so1", "bm1", "admin")]
    await set_office(client, tenant_a, admin, *OFFICE)
    eid = (await make_entry(client, so))["id"]
    await distance_once(None, batch=1000)
    assert (await client.get(f"/api/v1/entries/{eid}", headers=bm)).json()["distance_status"] == "done"
    mon = await as_(client, tenant_a, "monitor")
    r = await client.post(f"/api/v1/entries/{eid}/correct-so", headers=mon, json={"so_user_id": str(tenant_a["so2_id"])})
    assert r.status_code == 200, r.text
    d = (await client.get(f"/api/v1/entries/{eid}", headers=mon)).json()
    assert d["distance_status"] == "pending"
    await distance_once(None, batch=1000)  # Branch Two has no location
    assert (await client.get(f"/api/v1/entries/{eid}", headers=mon)).json()["distance_status"] == "no_branch_location"


def test_off_when_no_provider(monkeypatch):
    monkeypatch.setattr(distance, "get_settings", lambda: Settings(_env_file=None, jwt_private_key=new_private_key(), distance_provider="none"))
    assert distance_status_for_api("pending") == "off" and distance_status_for_api("done") == "done"
