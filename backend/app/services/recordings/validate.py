"""Server-side checks of what Gemini suggests. The model's answer is untrusted: only fields of the draft's form
version are kept, each value must be backed by what was really said, and values must pass the same rules as a typed
entry. When more than one value was said (a customer correcting the agent's read-back, two numbers), the most
likely one is kept and marked for checking, and the others are offered as alternatives the agent can pick with one
tap; a field is left blank only when nothing usable was said."""
import json
import re
from typing import Any

from app.services.phone import clean_phone, is_valid_phone
from app.services.recordings.forms import form_fields

_WS = re.compile(r"\s+")
# invisible characters Gemini sometimes puts in a value (zero-width spaces before "₹", direction marks, soft
# hyphens, control characters). The joiners U+200C / U+200D are kept: Indian scripts need them.
_INVISIBLE = re.compile("[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064"
                        "\u2066-\u2069\ufeff]")
# the rupee sign before an amount, or the "‹" Gemini once wrote in its place: written as "Rs. " like the prompt asks
_RUPEE = re.compile(r"(?:₹|\u2039|\bINR\b|\bRs\b\.?)\s*(?=\d)")
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
# a sentence that only says what was not talked about ("No other details about income were discussed.")
_NOT_DISCUSSED = re.compile(
    r"^(?:no|there (?:was|were) no)\b.*\b(?:discussed|mentioned|covered|specified|provided|shared)\b"
    r"|\b(?:was|were|are|is) not (?:discussed|mentioned|covered|specified)\b", re.IGNORECASE)
_DIGITS = re.compile(r"\d")
# a run of digits, possibly broken by spaces or dashes, long enough to be a mobile number (with 0 / +91)
_NUMBER_RUN = re.compile(r"(?:\+?\d[\d\s\-]{8,16}\d)")


def _norm(s: str) -> str:
    return _WS.sub(" ", s).strip().casefold()


def numbers_in(text: str) -> set[str]:
    """Every distinct valid mobile number written with digits in the text."""
    found = set()
    for run in _NUMBER_RUN.findall(text or ""):
        digits = "".join(_DIGITS.findall(run))
        # the whole run ("98765 43210", "+91 98765 43210"), else its last ten digits ("age 45 98765 43210")
        for c in (clean_phone(run), digits[-10:]):
            if is_valid_phone(c):
                found.add(c)
                break
    return found


def unseen(text: str) -> str:
    """The text without invisible characters."""
    return _INVISIBLE.sub("", text)


def tidy_summary(text: str) -> str:
    """The meeting summary without sentences that only list what was not discussed, and without sentences that
    repeat a mobile number (it has its own field)."""
    keep = [x for x in _SENTENCE_END.split(text.strip())
            if x.strip() and not _NOT_DISCUSSED.search(x.strip()) and not numbers_in(x)]
    return " ".join(keep).strip()


def clip(value: str, max_len: int) -> str:
    """Shortens a long text to max_len: at the end of a sentence when one ends in its second half, else at a word."""
    if len(value) <= max_len:
        return value
    cut = value[:max_len]
    end = max(cut.rfind(". "), cut.rfind(".\n"))
    if end >= max_len // 2:
        return cut[: end + 1]
    space = cut.rfind(" ")
    return (cut[:space] if space >= max_len // 2 else cut).rstrip()


def some_unbacked(items: list[dict]) -> bool:
    """A field was dropped because its quoted excerpt is not in the transcript. Seen with Gemini when it garbles the
    quoted words of a non-Latin script (Malayalam) although the values are right; asking once more usually helps."""
    return any(x["reason"] == "unsupported" for x in items)


def merge_answers(first: list[dict], second: list[dict]) -> list[dict]:
    """Field by field, the first answer's suggestion, else the second's, else the first answer's blank."""
    again = {x["field_id"]: x for x in second}
    return [x if x["status"] == "suggested" or again.get(x["field_id"], {}).get("status") != "suggested"
            else again[x["field_id"]] for x in first]


MAX_ALTERNATIVES = 3
_CONFIDENCE = ("high", "medium", "low")


def _blank(field_id: str, label: str, reason: str, alternatives: list[str] | None = None,
           note: str | None = None) -> dict:
    return {"field_id": field_id, "label": label, "value": None, "excerpt": None, "status": "blank",
            "reason": reason, "needs_check": False, "confidence": None, "alternatives": alternatives or [],
            "note": note if alternatives else None}


def _note(v: Any) -> str | None:
    """The model's one-line note for the agent: plain text, one line, at most 200 characters."""
    if not isinstance(v, str) or not unseen(v).strip():
        return None
    return clip(_WS.sub(" ", unseen(v)).strip(), 200)


def _phone_alternatives(value: str | None, model_alts: Any, spoken: set[str]) -> list[str]:
    """Other numbers for the field: the model's alternatives that are valid numbers, then every other valid number
    written in the transcript; never the value itself."""
    out: list[str] = []
    for a in (model_alts if isinstance(model_alts, list) else []):
        c = clean_phone(unseen(a)) if isinstance(a, str) else ""
        if is_valid_phone(c) and c != value and c not in out:
            out.append(c)
    for c in sorted(spoken):
        if c != value and c not in out:
            out.append(c)
    return out[:MAX_ALTERNATIVES]


def _name_alternatives(value: str, model_alts: Any, max_len: int) -> list[str]:
    out: list[str] = []
    for a in (model_alts if isinstance(model_alts, list) else []):
        a = unseen(a) if isinstance(a, str) else ""
        if a.strip() and not _DIGITS.search(a) and len(a.strip()) <= max_len:
            a = _WS.sub(" ", a).strip()
            if _norm(a) != _norm(value) and _norm(a) not in {_norm(x) for x in out}:
                out.append(a)
    return out[:MAX_ALTERNATIVES]


def _items(raw: Any) -> list[dict] | None:
    """The list of {field_id, value, excerpt} items, or None when the answer is not in the agreed shape."""
    if isinstance(raw, (str, bytes)):
        try:
            raw = json.loads(raw)
        except (ValueError, TypeError):
            return None
    if not isinstance(raw, dict) or not isinstance(raw.get("fields"), list):
        return None
    return [x for x in raw["fields"] if isinstance(x, dict)]


def validate_suggestions(raw: Any, transcript: str, form_version: str) -> list[dict]:
    """One item per field of the form version, in form order: status "suggested" with value and excerpt, or "blank"
    with a reason (missing | conflicting | unsupported | invalid | ambiguous | invalid_output)."""
    fields = form_fields(form_version)
    items = _items(raw)
    if items is None:
        return [_blank(fid, spec.label, "invalid_output") for fid, spec in fields.items()]
    text = _norm(transcript)
    by_field: dict[str, list[dict]] = {}
    for it in items:
        fid = it.get("field_id")
        if fid in fields:  # anything else (made-up or loan fields) is dropped
            by_field.setdefault(fid, []).append(it)

    spoken = numbers_in(transcript)
    out = []
    for fid, spec in fields.items():
        # the model answers once per field; should it answer twice, its first answer counts
        it = next((x for x in by_field.get(fid, [])
                   if isinstance(x.get("value"), str) and unseen(x["value"]).strip()), None)
        first = (by_field.get(fid) or [{}])[0]
        alts_raw = (it or first).get("alternatives")
        note = _note((it or first).get("note"))
        confidence = (it or first).get("confidence")
        confidence = confidence if confidence in _CONFIDENCE else None
        if it is None:
            # nothing chosen; still offer the numbers that were said, so the agent can pick one with a tap
            alts = _phone_alternatives(None, alts_raw, spoken) if spec.kind == "phone" else []
            out.append(_blank(fid, spec.label, "missing", alts,
                              note or ("Numbers heard in the recording: pick the right one." if alts else None)))
            continue
        value = unseen(it["value"]).strip()
        ex = it.get("excerpt")
        excerpt = ex.strip() if isinstance(ex, str) else ""
        backed = bool(excerpt) and _norm(excerpt) in text
        needs_check = confidence in ("medium", "low")
        alternatives: list[str] = []
        if spec.kind == "phone":
            value = clean_phone(value)
            if not is_valid_phone(value):
                alts = _phone_alternatives(None, alts_raw, spoken)
                out.append(_blank(fid, spec.label, "invalid", alts,
                                  "Numbers heard in the recording: pick the right one." if alts else None))
                continue
            written = value in spoken  # the number appears in digits somewhere in the transcript
            if not (written or backed):
                alts = _phone_alternatives(None, alts_raw, spoken)
                out.append(_blank(fid, spec.label, "unsupported", alts,
                                  "Numbers heard in the recording: pick the right one." if alts else None))
                continue
            alternatives = _phone_alternatives(value, alts_raw, spoken)
            # said in words, put together from a correction, or other numbers were said: the agent checks it
            needs_check = needs_check or not written or bool(alternatives)
            if not excerpt or not backed:
                excerpt = value  # the digits themselves are the proof
        elif spec.kind == "name":
            if not backed:
                out.append(_blank(fid, spec.label, "unsupported"))  # no proof in what was actually said
                continue
            value = _WS.sub(" ", value)
            if _DIGITS.search(value) or len(value) > spec.max_len:
                out.append(_blank(fid, spec.label, "invalid"))
                continue
            alternatives = _name_alternatives(value, alts_raw, spec.max_len)
            needs_check = needs_check or bool(alternatives)
        else:
            if not backed:
                out.append(_blank(fid, spec.label, "unsupported"))
                continue
            value = _RUPEE.sub("Rs. ", value)
            if spec.max_len > 500:  # the meeting summary (the purpose is one short line)
                value = tidy_summary(value)
                if not value:
                    out.append(_blank(fid, spec.label, "missing"))
                    continue
            value = clip(value, spec.max_len)
            needs_check = confidence == "low"
        out.append({"field_id": fid, "label": spec.label, "value": value, "excerpt": excerpt[:500],
                    "status": "suggested", "reason": None, "needs_check": needs_check, "confidence": confidence,
                    "alternatives": alternatives, "note": note if (needs_check or alternatives) else None})
    return out
