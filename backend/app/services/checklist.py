"""The loan checklist: which items a loan needs, which are collected, and the login it holds back until all are.

The built-in items are Aham's "Simple login Docs" list. A company can switch any of them off and add its own
(checklist_items). A file item is collected once a document of one of its types is on the entry for that person;
the IMD once its date and receipt number are recorded."""
import uuid
from dataclasses import dataclass, replace

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import CallAttempt, ChecklistItem, EntryChecklist, EntryDocument, SankalpEntry
from app.services.sankalp import rules as R

LOAN_TYPES = [n for n in R.LOAN_NEED if n != R.NO_LOAN]
INCOMES = R.INCOME
APPLICANT, CO_APPLICANT = "applicant", "co_applicant"
PEOPLE = {APPLICANT: "Applicant", CO_APPLICANT: "Co-applicant"}
IMD_HOME, IMD_LAP = 2500, 5000

_HL = {"Home purchase", "Self-construction", "Plot + construction", "Improvement or extension", "Balance transfer",
       "BT + construction"}
_LAP = {"LAP", "BT + LAP"}
_BT = {"Balance transfer", "BT + construction", "BT + LAP"}
_PURCHASE = {"Home purchase", "Plot + construction"}

# applies -> (label for the settings screen, does it apply to this loan type and income)
APPLIES = {
    "all": ("Every loan", lambda loan, income: True),
    "hl": ("Home loan", lambda loan, income: loan in _HL),
    "lap": ("Loan against property", lambda loan, income: loan in _LAP),
    "bt": ("Balance transfer", lambda loan, income: loan in _BT),
    "purchase": ("Purchase", lambda loan, income: loan in _PURCHASE),
    "business": ("Business (self-employed)", lambda loan, income: income == "Self-employed"),
    "salaried": ("Salaried", lambda loan, income: income == "Salaried"),
}


@dataclass(frozen=True)
class Item:
    key: str
    label: str
    applies: str
    category: str | None = None  # None: a payment, not a file
    types: tuple[str, ...] = ()  # document types that collect it; with more than one, any of them
    per_applicant: bool = False
    custom: bool = False
    enabled: bool = True


BUILTIN = [
    Item("imd", "IMD (login fee)", "all"),
    Item("photo", "Photo", "all", "application", ("Customer Photograph",), per_applicant=True),
    Item("aadhaar", "Aadhaar card", "all", "kyc", ("Aadhaar Card",), per_applicant=True),
    Item("pan", "PAN card", "all", "kyc", ("PAN Card",), per_applicant=True),
    Item("bank_statement", "Bank statement (1 year)", "all", "income", ("Bank Statement (1 Yr)",), per_applicant=True),
    Item("property_docs", "Property documents", "all", "property",
         ("Property Documents", "Sale Deed / Agreement", "Patta / Khata Certificate", "Encumbrance Certificate (EC)")),
    Item("estimation_plan", "Estimation or plan", "hl", "property", ("Estimation", "Approved Building Plan")),
    Item("htr", "House tax receipt (HTR)", "lap", "property", ("Tax Receipt",)),
    Item("eb_bill", "EB bill", "lap", "property", ("EB Bill",)),
    Item("soa", "Loan statement (SOA)", "bt", "income", ("SOA",)),
    Item("modtd", "MODTD", "bt", "property", ("MODTD",)),
    Item("sale_agreement", "Sale agreement", "purchase", "property", ("Sale Agreement",)),
    Item("msme", "MSME certificate", "business", "income", ("MSME Certificate",)),
    Item("business_bills", "Business bills", "business", "income", ("Business Bills",)),
    Item("salary_slip", "Salary slip", "salaried", "income", ("Salary Slip (Last 3 Mo)",)),
    Item("salary_certificate", "Salary certificate", "salaried", "income", ("Salary Certificate",)),
]
BUILTIN_KEYS = {i.key for i in BUILTIN}


def imd_due(loan: str) -> int:
    return IMD_LAP if loan in _LAP else IMD_HOME


async def company_items(s: AsyncSession, company_id: uuid.UUID) -> list[Item]:
    """Every item of the company, switched-off ones too: the built-ins, then its own in the order added."""
    rows = (await s.execute(select(ChecklistItem).where(ChecklistItem.company_id == company_id)
                            .order_by(ChecklistItem.created_at, ChecklistItem.key))).scalars().all()
    changed = {r.key: r for r in rows}
    out = [_changed(i, changed[i.key]) if i.key in changed else i for i in BUILTIN]
    out += [Item(r.key, r.label, r.applies, r.category, (r.label,), per_applicant=r.per_applicant, custom=True,
                 enabled=r.enabled) for r in rows if r.custom]
    return out


def _changed(i: Item, r: ChecklistItem) -> Item:
    """A built-in item with the company's changes. A row without a label only switches it off or on. The document
    types that collect it stay, so files already attached still count after a rename."""
    edit = {"label": r.label, "applies": r.applies, "per_applicant": r.per_applicant} if r.label else {}
    return replace(i, enabled=r.enabled, **edit)


def item_dict(i: Item) -> dict:
    return {"key": i.key, "label": i.label, "applies": i.applies, "applies_label": APPLIES[i.applies][0],
            "per_applicant": i.per_applicant, "payment": i.category is None, "category": i.category,
            "types": list(i.types), "custom": i.custom, "enabled": i.enabled}


async def _call_answers(s: AsyncSession, entry_id: uuid.UUID) -> dict:
    last = (await s.execute(select(CallAttempt.answers).where(CallAttempt.entry_id == entry_id,
                                                              CallAttempt.outcome == R.CONNECTED)
                            .order_by(CallAttempt.created_at.desc()).limit(1))).scalar_one_or_none()
    return last or {}


async def entry_checklist(s: AsyncSession, e: SankalpEntry) -> dict:
    row = await s.get(EntryChecklist, e.id)
    heard = await _call_answers(s, e.id)
    heard_loan = heard.get("loan_need") if heard.get("loan_need") in LOAN_TYPES else None
    set_loan, set_income = (row.loan_type, row.income) if row else (None, None)
    loan, income = set_loan or heard_loan, set_income or heard.get("income")
    co = bool(row and row.has_co_applicant)

    have = {(d.applicant, (d.sub_type or "").casefold()): True for d in
            (await s.execute(select(EntryDocument.applicant, EntryDocument.sub_type)
                             .where(EntryDocument.entry_id == e.id))).all()}
    amount = None if not loan else imd_due(loan)
    recorded = row.imd_amount if row and row.imd_paid_on and row.imd_receipt_no else None
    # a payment recorded for a home loan does not cover the larger IMD if the loan turns out to be a LAP
    paid = recorded is not None and recorded >= (amount or 0)

    lines = []
    for i in await company_items(s, e.company_id):
        if not i.enabled or not APPLIES[i.applies][1](loan, income):
            continue
        payment = i.category is None
        # the property (and any other shared) document is one per loan, whoever it was filed under
        people = [APPLICANT, CO_APPLICANT] if i.per_applicant and co else [APPLICANT]
        for who in people:
            done = paid if payment else any(
                have.get((p, t.casefold())) for t in i.types
                for p in ((who,) if i.per_applicant else (APPLICANT, CO_APPLICANT)))
            label = f"{i.label} ({PEOPLE[who].lower()})" if i.per_applicant and co else i.label
            lines.append({"key": i.key, "label": label, "applicant": who, "done": bool(done), "payment": payment,
                          "category": i.category, "types": list(i.types)})

    # without both, the list itself is not yet known, so nothing counts as complete
    unknown = [name for name, value in (("Loan type", loan), ("Income type", income)) if not value]
    missing = unknown + [x["label"] for x in lines if not x["done"]]
    return {
        "loan_type": loan, "loan_type_set": set_loan, "income": income, "income_set": set_income,
        "has_co_applicant": co,
        "imd": {"amount": amount, "recorded_amount": recorded, "paid_on": row.imd_paid_on if row else None,
                "receipt_no": row.imd_receipt_no if row else None},
        "items": lines, "done": sum(x["done"] for x in lines), "total": len(lines),
        "complete": not missing, "missing": missing,
        "logged_in_incomplete": e.lead_outcome == R.LOGGED_IN and bool(missing),
        "loan_types": LOAN_TYPES, "incomes": INCOMES,
    }


async def require_complete(s: AsyncSession, e: SankalpEntry) -> None:
    """A loan is marked logged in only once everything on its checklist is collected."""
    check = await entry_checklist(s, e)
    if not check["complete"]:
        raise HTTPException(409, {"code": "checklist_incomplete", "missing": check["missing"],
                                  "message": "This loan cannot be marked logged in yet. Still to collect: "
                                             f"{', '.join(check['missing'])}"})
