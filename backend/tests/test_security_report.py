"""The findings of the December 2026 security assessment, each pinned by a test (docs/security.md)."""
import uuid
from datetime import datetime, timedelta, timezone

import jwt
from sqlalchemy import update

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.models import SankalpEntry
from tests.conftest import PASSWORD, as_, auth, login, make_entry

ME = "/api/v1/auth/me"


# ---------------------------------------------------------------- 01 sign-out ends the access token at once
async def test_logout_with_the_access_token_alone_ends_the_session(client, tenant_a):
    tok = await login(client, tenant_a["bm1_email"], key="bm1")
    h = auth(tok)
    assert (await client.get(ME, headers=h)).status_code == 200
    r = await client.post("/api/v1/auth/logout", headers=h)  # no body: what the assessment sent (was 422)
    assert r.status_code == 204
    assert (await client.get(ME, headers=h)).status_code == 401  # not 15 minutes later: now
    assert (await client.post("/api/v1/auth/refresh", json={"refresh_token": tok["refresh_token"]})).status_code == 401


async def test_logout_with_the_refresh_token_also_ends_its_access_tokens(client, tenant_a):
    tok = await login(client, tenant_a["admin_email"], key="admin")
    assert (await client.post("/api/v1/auth/logout", json={"refresh_token": tok["refresh_token"]})).status_code == 204
    assert (await client.get(ME, headers=auth(tok))).status_code == 401


async def test_refresh_keeps_the_session_and_logout_ends_every_token_of_it(client, tenant_a):
    first = await login(client, tenant_a["rm1_email"], key="rm1")
    second = (await client.post("/api/v1/auth/refresh", json={"refresh_token": first["refresh_token"]})).json()
    assert (await client.get(ME, headers=auth(first))).status_code == 200  # same session: requests in flight go on
    assert (await client.get(ME, headers=auth(second))).status_code == 200
    await client.post("/api/v1/auth/logout", headers=auth(second), json={"refresh_token": second["refresh_token"]})
    assert (await client.get(ME, headers=auth(first))).status_code == 401
    assert (await client.get(ME, headers=auth(second))).status_code == 401


async def test_signing_out_one_session_leaves_the_others(client, tenant_a):
    phone = await login(client, tenant_a["so1_email"], key="so1")
    tablet = await login(client, tenant_a["so1_email"], key="so1")
    await client.post("/api/v1/auth/logout", headers=auth(phone))
    assert (await client.get(ME, headers=auth(phone))).status_code == 401
    assert (await client.get(ME, headers=auth(tablet))).status_code == 200


async def test_password_change_ends_the_other_sessions_access_tokens(client, tenant_a):
    other = await login(client, tenant_a["bm3_email"], key="bm3")
    mine = await login(client, tenant_a["bm3_email"], key="bm3")
    r = await client.post("/api/v1/auth/change-password", headers=auth(mine),
                          json={"current_password": PASSWORD, "new_password": "N3w-Passw0rd!x"})
    assert r.status_code == 200, r.text
    assert (await client.get(ME, headers=auth(other))).status_code == 401
    assert (await client.get(ME, headers=auth(r.json()))).status_code == 200


async def test_tokens_carry_a_session_and_an_id_and_old_style_tokens_are_refused(client, tenant_a):
    tok = await login(client, tenant_a["pm_email"], key="pm")
    claims = jwt.decode(tok["access_token"], options={"verify_signature": False})
    assert uuid.UUID(claims["sid"]) and len(claims["jti"]) == 32
    again = jwt.decode((await login(client, tenant_a["pm_email"], key="pm"))["access_token"], options={"verify_signature": False})
    assert again["jti"] != claims["jti"]
    # a correctly signed token without a session (as issued before this change) is no longer accepted
    now = datetime.now(timezone.utc)
    old = jwt.encode({k: v for k, v in claims.items() if k not in ("sid", "jti", "iat", "exp")} | {
        "iat": now, "exp": now + timedelta(minutes=5)}, get_settings().jwt_secret, algorithm="HS256")
    assert (await client.get(ME, headers={"Authorization": f"Bearer {old}"})).status_code == 401


async def test_logout_with_nothing_or_garbage_is_harmless(client):
    assert (await client.post("/api/v1/auth/logout")).status_code == 204
    assert (await client.post("/api/v1/auth/logout", json={"refresh_token": "nope"},
                              headers={"Authorization": "Bearer nope"})).status_code == 204


# ---------------------------------------------------------------- 02 out-of-scope filters are refused
async def test_out_of_scope_filters_are_refused(client, tenant_a):
    t = tenant_a
    rm, bm, cm = await as_(client, t, "rm1"), await as_(client, t, "bm1"), await as_(client, t, "cm1")
    for url in ("/api/v1/dashboard", "/api/v1/compliance", "/api/v1/entries", "/api/v1/irr/report"):
        r = await client.get(url, headers=rm, params={"region_id": str(t["r2"])})  # RBH of R1 asks for R2
        assert r.status_code == 403 and r.json()["detail"]["code"] == "out_of_scope", url
    assert (await client.get("/api/v1/entries", headers=rm, params={"region_id": str(t["r1"])})).status_code == 200
    assert (await client.get("/api/v1/entries", headers=bm, params={"branch_id": str(t["b3"])})).status_code == 403
    assert (await client.get("/api/v1/entries", headers=bm, params={"branch_id": str(t["b1"])})).status_code == 200
    assert (await client.get("/api/v1/compliance", headers=bm, params={"region_id": str(t["r1"])})).status_code == 200
    assert (await client.get("/api/v1/entries", headers=cm, params={"branch_id": str(t["b2"])})).status_code == 403
    assert (await client.get("/api/v1/entries", headers=cm, params={"cluster_id": str(t["c1"])})).status_code == 200
    # a random id is outside everyone's branch scope
    assert (await client.get("/api/v1/entries", headers=bm, params={"region_id": str(uuid.uuid4())})).status_code == 403


async def test_company_wide_roles_and_callers_are_not_refused(client, tenant_a):
    t = tenant_a
    for key in ("pm", "admin", "monitor"):
        r = await client.get("/api/v1/entries", headers=await as_(client, t, key), params={"region_id": str(t["r2"])})
        assert r.status_code == 200, key
    r = await client.get("/api/v1/entries", headers=await as_(client, t, "caller1"), params={"branch_id": str(t["b3"])})
    assert r.status_code == 200  # a caller's list is limited by allocation, not by branch


async def test_scope_guard_leaves_bad_input_and_missing_auth_to_the_endpoint(client, tenant_a):
    bm = await as_(client, tenant_a, "bm1")
    assert (await client.get("/api/v1/entries", headers=bm, params={"region_id": "not-a-uuid"})).status_code == 422
    assert (await client.get("/api/v1/entries", params={"region_id": str(tenant_a["r2"])})).status_code == 401


# ---------------------------------------------------------------- 03 settings
async def test_full_settings_are_admin_only_and_the_app_reads_a_small_public_part(client, tenant_a):
    for key in ("caller1", "master", "so1", "bm1", "rm1", "pm", "monitor", "mis"):
        assert (await client.get("/api/v1/settings", headers=await as_(client, tenant_a, key))).status_code == 403, key
    assert "green_channel_purchase_limit" in (await client.get("/api/v1/settings", headers=await as_(client, tenant_a, "admin"))).json()
    pub = (await client.get("/api/v1/settings/public", headers=await as_(client, tenant_a, "so1"))).json()
    assert set(pub) == {"recording_conversation_enabled", "recording_dictation_enabled", "recording_consent_notice",
                        "recording_consent_notice_version"}


# ---------------------------------------------------------------- 04 employee roster
async def _employees(client, t, key, **params):
    r = await client.get("/api/v1/employees", headers=await as_(client, t, key), params={"page_size": 200, **params})
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def test_call_centre_lead_sees_only_call_centre_staff_without_contact_details(client, tenant_a):
    people = await _employees(client, tenant_a, "master")
    assert people and {p["role"] for p in people} <= {"caller", "master_owner"}
    assert all(p["email"] is None and p["must_change_password"] is False for p in people)
    assert await _employees(client, tenant_a, "master", role="admin") == []
    callers = await _employees(client, tenant_a, "master", role="caller")
    assert {p["employee_code"] for p in callers} == {tenant_a["caller1_code"], tenant_a["caller2_code"]}
    # e-mail addresses cannot be found by searching either
    assert await _employees(client, tenant_a, "master", q=tenant_a["caller1_email"]) == []


async def test_roster_views_of_hr_managers_and_admin(client, tenant_a):
    hr = await _employees(client, tenant_a, "monitor")
    assert "admin" in {p["role"] for p in hr} and all(p["email"] is None for p in hr)  # whole roster, no e-mails
    bm = await _employees(client, tenant_a, "bm1")
    assert bm and all(p["branch_id"] == str(tenant_a["b1"]) for p in bm) and all(p["email"] is None for p in bm)
    admin = await _employees(client, tenant_a, "admin")
    assert any(p["email"] for p in admin)


# ---------------------------------------------------------------- 05 branches
async def test_callers_see_only_the_branches_of_their_own_entries(client, tenant_a):
    t = tenant_a
    branches = lambda key: client.get("/api/v1/branches", headers=key)  # noqa: E731
    caller = await as_(client, t, "caller1")
    assert (await branches(caller)).json() == []
    e = await make_entry(client, await as_(client, t, "so3"))  # an entry of Branch Three
    async with SessionLocal() as s:
        await s.execute(update(SankalpEntry).where(SankalpEntry.id == uuid.UUID(e["id"])).values(first_caller_id=t["caller1_id"]))
        await s.commit()
    assert [b["name"] for b in (await branches(caller)).json()] == ["Branch Three"]
    assert (await branches(await as_(client, t, "caller2"))).json() == []
    assert len((await branches(await as_(client, t, "master"))).json()) == 3  # the lead allocates across branches
    assert [b["name"] for b in (await branches(await as_(client, t, "bm1"))).json()] == ["Branch One"]


# ---------------------------------------------------------------- Cache-Control
async def test_api_answers_are_never_cached(client, tenant_a):
    r = await client.get(ME, headers=await as_(client, tenant_a, "admin"))
    assert r.headers["cache-control"] == "no-store"
    assert (await client.get("/api/v1/auth/me")).headers["cache-control"] == "no-store"  # errors too


async def test_region_and_cluster_lists_follow_the_same_scope(client, tenant_a):
    t = tenant_a
    names = lambda r: [x["name"] for x in r.json()]  # noqa: E731
    bm3, rm1, pm = await as_(client, t, "bm3"), await as_(client, t, "rm1"), await as_(client, t, "pm")
    assert names(await client.get("/api/v1/regions", headers=bm3)) == ["Region Two"]
    assert names(await client.get("/api/v1/clusters", headers=bm3)) == []  # Branch Three has no cluster
    assert names(await client.get("/api/v1/regions", headers=rm1)) == ["Region One"]
    assert names(await client.get("/api/v1/clusters", headers=rm1)) == ["Cluster One"]
    assert names(await client.get("/api/v1/regions", headers=pm)) == ["Region One", "Region Two"]
    assert names(await client.get("/api/v1/regions", headers=await as_(client, t, "caller1"))) == []
