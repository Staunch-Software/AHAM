"""The meeting form's versions and the fields a recording may suggest values for.

The form itself is fixed in code; a version names the fields that existed when the phone made the draft, so a
suggestion is only ever made for a field of the draft's own version. Field IDs are the keys the server already
uses for an entry (EntryIn), so they never change meaning."""
from dataclasses import dataclass, replace

# 1: app 1.5.0 (name, phone, description). 2: app 1.6.0 adds the purpose of visit.
CURRENT_FORM_VERSION = "sankalp-entry-2"

# The six primary languages an agent can choose for a recording (BCP-47 codes Speech-to-Text uses).
LANGUAGES: dict[str, str] = {
    "ta-IN": "Tamil", "en-IN": "English (India)", "kn-IN": "Kannada",
    "ml-IN": "Malayalam", "te-IN": "Telugu", "hi-IN": "Hindi",
}


@dataclass(frozen=True)
class FieldSpec:
    label: str
    kind: str  # name | phone | text
    max_len: int
    guide: str  # what the field holds, for Gemini


_NAME = FieldSpec(
    "Contact name", "name", 200,
    "The full name of the customer or person the agent met (never the agent's own name).")
_PHONE = FieldSpec(
    "WhatsApp number", "phone", 10,
    "The customer's 10-digit Indian mobile / WhatsApp number, digits only.")
_PURPOSE = FieldSpec(
    "Purpose of visit", "text", 150,
    "One short line in English, at most 12 words, saying why the agent met this person, like a subject line "
    "(for example: Home loan to build a new house on own plot). No names or phone numbers.")
_DISCUSSION = FieldSpec(
    "Meeting discussion", "text", 2000,
    "A detailed summary in English of what was discussed, in plain sentences (one or two short paragraphs, at most "
    "about 250 words): what the customer needs, the loan amount, their work and income, the property, existing "
    "loans, documents asked for, and the next steps agreed, as far as each was said. Leave out anything that was "
    "not said, and do not repeat the phone number. No headings, lists or markdown.")

FORMS: dict[str, dict[str, FieldSpec]] = {
    "sankalp-entry-1": {"person_name": _NAME, "phone": _PHONE,
                        "description": replace(_DISCUSSION, label="Meeting description")},
    "sankalp-entry-2": {"person_name": _NAME, "phone": _PHONE, "purpose": _PURPOSE, "description": _DISCUSSION},
}


def form_fields(form_version: str) -> dict[str, FieldSpec]:
    return FORMS[form_version]
