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
    "The full name of the customer the agent met, written as on a form: English letters, the usual Indian "
    "spelling, each word capitalised (for example: Murugan Selvam, K. Lakshmi). Join the first name and the "
    "surname or initial when they are said apart, and use the spelling the customer gives or confirms. Never the "
    "agent's own name, the company's name, or a relative who is only mentioned. No titles or forms of address "
    "(Sir, Madam, Mr, Mrs, Dr, Anna, Akka, Amma, Saar, ji, garu, avargal).")
_PHONE = FieldSpec(
    "WhatsApp number", "phone", 10,
    "The number to reach the customer on WhatsApp: a 10-digit Indian mobile number, digits only. If the customer "
    "gives a separate WhatsApp number, use that one.")
_PURPOSE = FieldSpec(
    "Purpose of visit", "text", 150,
    "One short line in English, at most 14 words, like a subject line, from the customer's final decision: the "
    "kind of loan and what it is for, with the amount when one was said (for example: Home loan to build a house "
    "on own plot, about Rs. 20 lakh; Loan to buy a ready flat; Home improvement loan for roof repair; Balance "
    "transfer of existing home loan). Work it out from the conversation even when nobody says it as one sentence. "
    "No names or phone numbers.")
_DISCUSSION = FieldSpec(
    "Meeting discussion", "text", 2000,
    "A detailed summary in English for the loan officer who follows up, in plain sentences (one or two short "
    "paragraphs, at most about 250 words), using only the final, corrected facts: what the customer needs and why; "
    "the loan amount; the property (what it is, where, own plot or purchase, value, stage of work); their work, "
    "monthly income and any co-applicant; existing loans and EMIs; documents asked for; and the next step agreed, "
    "with its day or date. Write amounts the Indian way (Rs. 20 lakh, Rs. 30,000 a month). If something that was "
    "said stayed unclear, say so briefly. Write only about what was said, and never add a sentence about what was not "
    "discussed (no \"No details about income or documents were discussed\"). Leave out small talk and every phone "
    "number. No headings, lists or markdown.")

FORMS: dict[str, dict[str, FieldSpec]] = {
    "sankalp-entry-1": {"person_name": _NAME, "phone": _PHONE,
                        "description": replace(_DISCUSSION, label="Meeting description")},
    "sankalp-entry-2": {"person_name": _NAME, "phone": _PHONE, "purpose": _PURPOSE, "description": _DISCUSSION},
}


def form_fields(form_version: str) -> dict[str, FieldSpec]:
    return FORMS[form_version]
