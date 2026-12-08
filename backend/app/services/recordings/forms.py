"""The meeting form's versions and the fields a recording may suggest values for.

The form itself is fixed in code; a version names the fields that existed when the phone made the draft, so a
suggestion is only ever made for a field of the draft's own version. Field IDs are the keys the server already
uses for an entry (EntryIn), so they never change meaning."""
from dataclasses import dataclass

CURRENT_FORM_VERSION = "sankalp-entry-1"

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


FORMS: dict[str, dict[str, FieldSpec]] = {
    "sankalp-entry-1": {
        "person_name": FieldSpec(
            "Contact name", "name", 200,
            "The full name of the customer or person the agent met (never the agent's own name)."),
        "phone": FieldSpec(
            "WhatsApp number", "phone", 10,
            "The customer's 10-digit Indian mobile / WhatsApp number, digits only."),
        "description": FieldSpec(
            "Meeting description", "text", 2000,
            "One or two short sentences in English on what the customer wants or what was discussed."),
    },
}


def form_fields(form_version: str) -> dict[str, FieldSpec]:
    return FORMS[form_version]
