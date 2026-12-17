"""Km from the SO's branch office to the meeting point (the entry's GPS at the Submit press).

Road distance from the Google Routes API (computeRoutes, driving, traffic not considered: billed as Compute Routes
Essentials), or the straight line (haversine) when Google finds no route or the provider is "straight". The road
distance is the route Google suggests, not the path the SO actually travelled.
"""
import math
from functools import lru_cache
from typing import Protocol

import httpx

from app.core.config import get_settings

EARTH_RADIUS_KM = 6371.0088


def straight_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in km (haversine): a ruler on the map between the two points."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


class RoadDistance(Protocol):
    async def road_km(self, origin: tuple[float, float], destination: tuple[float, float]) -> float | None: ...


class GoogleRoutes:
    """Driving distance from the Routes API. None when Google finds no route (e.g. a point in the sea); raises on
    a refused key or a network problem, so the worker can try again."""

    URL = "https://routes.googleapis.com/directions/v2:computeRoutes"

    def __init__(self, api_key: str, client: httpx.AsyncClient | None = None):
        self._key = api_key
        self._client = client or httpx.AsyncClient(timeout=10.0)

    async def road_km(self, origin: tuple[float, float], destination: tuple[float, float]) -> float | None:
        def point(p: tuple[float, float]) -> dict:
            return {"location": {"latLng": {"latitude": round(p[0], 6), "longitude": round(p[1], 6)}}}

        body = {"origin": point(origin), "destination": point(destination), "travelMode": "DRIVE",
                "routingPreference": "TRAFFIC_UNAWARE", "units": "METRIC"}
        # only the distance is asked for: the field mask keeps the request in the Essentials SKU and the answer small
        r = await self._client.post(self.URL, json=body, headers={"X-Goog-Api-Key": self._key,
                                                                  "X-Goog-FieldMask": "routes.distanceMeters"})
        if r.status_code != 200:
            try:
                err = r.json().get("error", {})
            except ValueError:
                err = {}
            raise RuntimeError(f"Google Routes {r.status_code} {err.get('status', '')}: {str(err.get('message', ''))[:160]}")
        routes = r.json().get("routes") or []
        meters = routes[0].get("distanceMeters") if routes else None
        return None if meters is None else meters / 1000.0


@lru_cache
def get_road_distance() -> RoadDistance | None:
    s = get_settings()
    return GoogleRoutes(s.google_maps_api_key) if s.distance_provider == "google" else None


def distance_status_for_api(status: str | None) -> str | None:
    """'off' when no distance provider is configured, so the screens don't show "Working out…" forever."""
    if status == "pending" and get_settings().distance_provider == "none":
        return "off"
    return status
