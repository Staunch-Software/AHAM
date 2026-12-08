"""Server-side checks of what Gemini suggests. The model's answer is untrusted: only fields of the draft's form
version are kept, each value must be backed by an excerpt that really is in the transcript, values must pass the
same rules as a typed entry, and anything missing, ambiguous or conflicting is left blank."""
import json
import re
from typing import Any

from app.services.phone import clean_phone, is_valid_phone
from app.services.recordings.forms import form_fields

_WS = re.compile(r"\s+")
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


def nothing_backed(items: list[dict]) -> bool:
    """No field could be kept because no quoted excerpt is in the transcript. Seen with Gemini when it garbles the
    quoted words of a non-Latin script (Malayalam) although the values are right; asking once more usually helps."""
    return not any(x["status"] == "suggested" for x in items) and any(x["reason"] == "unsupported" for x in items)


def _blank(field_id: str, label: str, reason: str) -> dict:
    return {"field_id": field_id, "label": label, "value": None, "excerpt": None, "status": "blank",
            "reason": reason, "needs_check": False}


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

    out = []
    for fid, spec in fields.items():
        cands = []
        for it in by_field.get(fid, []):
            v, ex = it.get("value"), it.get("excerpt")
            if isinstance(v, str) and v.strip():
                cands.append((v.strip(), ex.strip() if isinstance(ex, str) else ""))
        if not cands:
            out.append(_blank(fid, spec.label, "missing"))
            continue
        values = {(clean_phone(v) if spec.kind == "phone" else _norm(v)) for v, _ in cands}
        if len(values) > 1:
            out.append(_blank(fid, spec.label, "conflicting"))
            continue
        value, excerpt = cands[0]
        if not excerpt or _norm(excerpt) not in text:
            out.append(_blank(fid, spec.label, "unsupported"))  # no proof in what was actually said
            continue
        needs_check = False
        if spec.kind == "phone":
            value = clean_phone(value)
            if not is_valid_phone(value):
                out.append(_blank(fid, spec.label, "invalid"))
                continue
            spoken = numbers_in(transcript)
            if len(spoken) > 1:
                out.append(_blank(fid, spec.label, "ambiguous"))  # two different numbers were said
                continue
            in_excerpt = numbers_in(excerpt)
            if in_excerpt and value not in in_excerpt:
                out.append(_blank(fid, spec.label, "unsupported"))
                continue
            needs_check = not in_excerpt  # said in words: the agent should check the digits
        elif spec.kind == "name":
            if _DIGITS.search(value) or len(value) > spec.max_len:
                out.append(_blank(fid, spec.label, "invalid"))
                continue
        else:
            value = clip(value, spec.max_len)
        out.append({"field_id": fid, "label": spec.label, "value": value, "excerpt": excerpt[:500],
                    "status": "suggested", "reason": None, "needs_check": needs_check})
    return out
