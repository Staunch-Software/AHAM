"""The SO edits their own entry until a caller is assigned (name, number, category, purpose, notes). Made-up data."""
import pytest

from app.services.sankalp import rules as R
from tests.test_calling_flow import Flow, block_on, clock  # noqa: F401

pytestmark = pytest.mark.asyncio


def edit_body(e: dict, **over) -> dict:
    body = {"category": e.get("category", "lead"), "person_name": e.get("person_name", "Ravi"),
            "phone": e.get("phone", "9876543210"), "purpose": e.get("purpose"),
            "description": e.get("description", "Wants a home loan for a plot")}
    body.update(over)
    return body


async def edit(f: Flow, so: str, eid: str, body: dict, expect: int = 200) -> dict:
    r = await f.c.patch(f"/api/v1/entries/{eid}", headers=await f(so), json=body)
    assert r.status_code == expect, r.text
    return r.json()


async def test_edit_before_the_daily_run_changes_fields_and_writes_history(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    e = await f.entry("so1", phone="9811111111")
    mine = await f.get(e["id"], who="so1")
    assert mine["editable"] is True and mine["not_editable_reason"] is None

    out = await edit(f, "so1", e["id"], edit_body(mine, person_name="  Ravi  Kumar ", phone="+91 98111 11112",
                                                   category="prospect", purpose="Plot loan", description="Visit next week"))
    assert out["changes"]["phone"] == ["9811111111", "9811111112"]
    assert out["changes"]["category"] == ["lead", "prospect"]
    assert out["changes"]["person_name"] == ["Ravi", "Ravi  Kumar"]  # trimmed at the ends only
    d = await f.get(e["id"])
    assert (d["phone"], d["category"], d["purpose"], d["description"]) == ("9811111112", "prospect", "Plot loan",
                                                                           "Visit next week")
    assert d["entry_code"] == e["entry_code"] and d["editable"] is False  # the monitor never gets an Edit button
    edited = [h for h in d["history"] if h["kind"] == "edited"]
    assert len(edited) == 1 and edited[0]["by"] and edited[0]["detail"]["changes"]["purpose"] == [None, "Plot loan"]

    # nothing changed: no new history line
    again = await edit(f, "so1", e["id"], edit_body(await f.get(e["id"], who="so1")))
    assert again["changes"] == {}
    assert len([h for h in (await f.get(e["id"]))["history"] if h["kind"] == "edited"]) == 1


async def test_waiting_with_no_caller_is_editable_and_a_new_number_goes_back_to_the_run(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    e = await f.entry("so3", phone="9822222221")  # Branch Three has no caller of the day
    run = await f.run(clock.day)
    assert run["allocated"] == {"fresh": 1, "unassigned": 1}
    d = await f.get(e["id"], who="so3")
    assert d["selection_status"] == R.ALLOCATE and d["editable"] is True

    # the name alone: still selected, still waiting for a caller
    await edit(f, "so3", e["id"], edit_body(d, person_name="Asha"))
    assert (await f.get(e["id"]))["selection_status"] == R.ALLOCATE

    # a new number: back to the next daily run, the caller-less allocation removed
    out = await edit(f, "so3", e["id"], edit_body(d, person_name="Asha", phone="9822222222"))
    assert out["selection_status"] is None
    over = (await client.get("/api/v1/calls/allocations?unassigned=true", headers=await f("master"))).json()
    assert over["unassigned"] == 0
    hist = [h for h in (await f.get(e["id"]))["history"] if h["kind"] == "edited"]
    assert hist[-1]["detail"]["selection"] == "back to the next daily run"
    # the next run decides it again with the new number
    run2 = await f.run(clock.day)
    assert run2["selection"] == {R.ALLOCATE: 1}


async def test_locked_once_a_caller_is_assigned_or_has_called(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    e = await f.entry("so1", phone="9833333331")
    await f.callers(clock.day, {"b1": "caller1"})
    await f.run(clock.day)  # allocated at once to Branch One's caller of the day
    d = await f.get(e["id"], who="so1")
    assert d["editable"] is False and "caller has been assigned" in d["not_editable_reason"]
    r = await edit(f, "so1", e["id"], edit_body(d, person_name="Changed"), expect=409)
    assert r["detail"]["code"] == "not_editable" and r["detail"]["reason"] == "assigned"

    # assigned later by the master owner
    e2 = await f.entry("so3", phone="9833333332")
    await f.run(clock.day)
    over = (await client.get("/api/v1/calls/allocations?unassigned=true", headers=await f("master"))).json()
    alloc = next(i for i in over["items"] if i["entry_code"] == e2["entry_code"])
    assert (await f.get(e2["id"], who="so3"))["editable"] is True
    r = await client.post(f"/api/v1/calls/allocations/{alloc['allocation_id']}/assign", headers=await f("master"),
                          json={"caller_id": str(tenant_a["caller2_id"])})
    assert r.status_code == 200, r.text
    assert (await f.get(e2["id"], who="so3"))["editable"] is False

    # called
    await f.call("caller1", e["id"], outcome=R.RNR)
    r = await edit(f, "so1", e["id"], edit_body(d, person_name="Changed"), expect=409)
    assert r["detail"]["reason"] in ("called", "assigned")


async def test_only_the_owner_edits_and_every_field_is_checked(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    e = await f.entry("so1", phone="9844444441")
    d = await f.get(e["id"], who="so1")
    # another SO cannot even see it; a manager cannot edit (no entries.create)
    assert (await client.patch(f"/api/v1/entries/{e['id']}", headers=await f("so2"), json=edit_body(d))).status_code == 404
    assert (await client.patch(f"/api/v1/entries/{e['id']}", headers=await f("bm1"), json=edit_body(d))).status_code == 403

    r = await edit(f, "so1", e["id"], edit_body(d, person_name=" ", phone="12345", description=""), expect=422)
    assert {x["field"] for x in r["detail"]["errors"]} == {"person_name", "phone", "description"}
    r = await edit(f, "so1", e["id"], edit_body(d, category="contact_point"), expect=422)
    assert [x["field"] for x in r["detail"]["errors"]] == ["cp_subtype_id"]
    subtypes = (await client.get("/api/v1/cp-subtypes/active", headers=await f("so1"))).json()
    out = await edit(f, "so1", e["id"], edit_body(d, category="contact_point", cp_subtype_id=subtypes[0]["id"]))
    assert out["category"] == "contact_point"
    assert out["cp_subtype_label"] == subtypes[0]["label"]
    assert (await f.get(e["id"]))["call_group"] == "dsa_cp"
    assert (await client.patch(f"/api/v1/entries/{e['id']}", headers=await f("so1"),
                               json=edit_body(d, category="Dealer"))).status_code == 422


async def test_not_called_and_existing_customer_entries_lock_at_the_daily_run(client, tenant_a, clock):
    f = Flow(client, tenant_a)
    first = await f.entry("so1", phone="9855555551", hhmm="09:00")
    dup = await f.entry("so2", phone="9855555551", hhmm="09:30")  # same number later the same day: not called
    cust = await f.entry("so1", phone="9855555552", category="existing_customer", hhmm="11:00")
    assert (await f.get(cust["id"], who="so1"))["editable"] is True
    await block_on(f)
    await f.run(clock.day)
    d = await f.get(dup["id"], who="so2")
    assert d["selection_status"] != R.ALLOCATE and d["editable"] is False
    assert "daily run has already decided" in d["not_editable_reason"]
    c = await f.get(cust["id"], who="so1")
    assert c["selection_status"] is None and c["editable"] is False
    assert first["id"]  # the first entry of the number was selected (no caller of the day: still editable)
    assert (await f.get(first["id"], who="so1"))["editable"] is True
