"""Purpose of visit (app 1.6.0): a one-line subject of the meeting next to the meeting discussion, typed or
suggested from a recording. Older apps and bulk uploads without it still work."""
from app.services.recordings.forms import CURRENT_FORM_VERSION, form_fields
from app.services.recordings.validate import clip, validate_suggestions
from tests.conftest import as_, entry_body, make_entry


async def test_the_purpose_is_saved_and_shown_with_the_entry(client, tenant_a):
    so = await as_(client, tenant_a, "so1")
    made = await make_entry(client, so, purpose="  Home loan to build a new house  ")
    d = (await client.get(f"/api/v1/entries/{made['id']}", headers=await as_(client, tenant_a, "bm1"))).json()
    assert d["purpose"] == "Home loan to build a new house"


async def test_an_older_app_without_the_purpose_is_still_accepted(client, tenant_a):
    so = await as_(client, tenant_a, "so1")
    made = await make_entry(client, so)  # no purpose key at all, as app 1.5.0 sends it
    blank = await make_entry(client, so, purpose="   ")
    bm = await as_(client, tenant_a, "bm1")
    for e in (made, blank):
        assert (await client.get(f"/api/v1/entries/{e['id']}", headers=bm)).json()["purpose"] is None


async def test_a_purpose_longer_than_one_line_is_refused(client, tenant_a):
    so = await as_(client, tenant_a, "so1")
    r = await client.post("/api/v1/entries", json=entry_body(purpose="x" * 151), headers=so)
    assert r.status_code == 422


async def test_a_bulk_upload_may_carry_the_purpose(client, tenant_a):
    so1, mon = tenant_a["so1_code"], await as_(client, tenant_a, "monitor")
    csv = ("Emp ID,Date met,Time met,Category,CP sub-type,Name of person met,Mobile number,Purpose of visit,Description\n"
           f"{so1},2026-10-20,10:30,Lead,,Asha,98490 11111,Home loan for a flat,Wants a flat\n"
           f"{so1},2026-10-20,11:30,Lead,,Babu,98490 22222,,Plans to build next year\n")
    r = await client.post("/api/v1/imports/entries", headers=mon, files={"file": ("e.csv", csv.encode(), "text/csv")})
    assert r.status_code == 200, r.text
    assert r.json()["summary"]["new_entries"] == 2
    got = {}
    for name in ("Asha", "Babu"):
        eid = (await client.get("/api/v1/entries", params={"q": name}, headers=mon)).json()["items"][0]["id"]
        got[name] = (await client.get(f"/api/v1/entries/{eid}", headers=mon)).json()["purpose"]
    assert got == {"Asha": "Home loan for a flat", "Babu": None}


def test_the_current_form_asks_for_the_purpose_and_a_detailed_discussion():
    fields = form_fields(CURRENT_FORM_VERSION)
    assert list(fields) == ["person_name", "phone", "purpose", "description"]
    assert fields["purpose"].max_len == 150 and "English" in fields["purpose"].guide
    assert "detailed summary in English" in fields["description"].guide
    # recordings made with app 1.5.0 keep their own form: no purpose is ever suggested for them
    assert list(form_fields("sankalp-entry-1")) == ["person_name", "phone", "description"]


def test_purpose_and_discussion_suggestions_are_checked_like_the_others():
    transcript = ("my name is Ravi Kumar. my number is 98765 43210. I want a home loan to build a new house near "
                  "the bus stand. I earn forty five thousand a month.")
    answer = {"fields": [
        {"field_id": "purpose", "value": "Home loan to build a new house", "excerpt": "I want a home loan to build a new house"},
        {"field_id": "description", "value": "The customer wants a home loan to build a new house near the bus stand. "
                                              "He earns about 45,000 a month.",
         "excerpt": "I earn forty five thousand a month"},
    ]}
    out = {x["field_id"]: x for x in validate_suggestions(answer, transcript, CURRENT_FORM_VERSION)}
    assert out["purpose"]["status"] == "suggested" and out["purpose"]["value"] == "Home loan to build a new house"
    assert out["description"]["status"] == "suggested"
    # a purpose not backed by anything said is left blank
    made_up = {"fields": [{"field_id": "purpose", "value": "Balance transfer", "excerpt": "I want a balance transfer"}]}
    assert validate_suggestions(made_up, transcript, CURRENT_FORM_VERSION)[2]["status"] == "blank"


def test_a_long_discussion_is_cut_at_the_end_of_a_sentence():
    text = "First point was made. " * 120  # about 2,600 characters
    cut = clip(text.strip(), 2000)
    assert len(cut) <= 2000 and cut.endswith("made.")
    assert clip("short", 2000) == "short"
    words = clip("no full stop here " * 200, 100)  # no sentence end: cut between two words
    assert len(words) <= 100 and ("no full stop here " * 200).startswith(words + " ")
