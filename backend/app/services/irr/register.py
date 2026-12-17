"""Reading Aham's Disbursement Register export (CSV / Excel) into disbursement rows. Pure: no database, no web.

The register has one row per transaction, several per loan: only the "Txn DESC" values listed under IRR settings
(DISBURSEMENT TXN and EFT DISBURSEMENT by default) are disbursements. A "Txn DESC" that says reversal or cancel excludes
the disbursement with the same loan code and amount; every other row (insurance, GST, fees, ...) is skipped.

Every problem with a row is reported as {"row", "column", "value", "message"}: the spreadsheet row number, the column
heading as written in the file, what was found there, and what is wrong and how to fix it.
"""
import csv
import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from app.services.irr.settings import DEFAULT_COUNTED_TXNS, is_reversal, product_key, txn_key
from app.services.tabular import norm_header, parse_date, text

# field -> the heading of Aham's Disbursement Register export: the only heading accepted for it. Also the template's
# headings and how a missing column is named. Case, spaces and punctuation do not matter ("Loan Code" = "LOAN CODE").
LABELS = {
    "loan_account": "LOAN CODE", "disbursement_ref": "Disbursement Sr. no.",
    "disbursement_date": "Disbursement / Reversal Date", "product": "Scheme GROUP Name", "branch": "Branch Name",
    "amount": "Disbursement / Reversal Amount", "tenure": "Loan Period", "roi": "Interest Rate", "status": "Txn DESC",
    "customer_name": "BORNAME",
}
# field -> accepted headings, normalised (lowercase, punctuation as spaces). Never "CURRENT Interest Rate" or "Sanction
# Interest Rate" for the rate, nor "Transaction IRR" (in Aham's process note that is amount x tenure x rate).
COLUMNS: dict[str, list[str]] = {f: [norm_header(h)] for f, h in LABELS.items()}
# Every column but the customer name must be there. An empty loan code or Sr. no. is allowed; an empty Loan Period or
# Interest Rate makes the row an exception, not an error.
REQUIRED = tuple(f for f in LABELS if f != "customer_name")
TEMPLATE_ROWS = [
    ["1000200030004001", "1", "2026-11-05", "Self Construction", "Vijayawada", "3000000", "240", "15.50",
     "DISBURSEMENT TXN", "Ravi Kumar"],
    ["1000200030004001", "2", "2026-11-05", "Self Construction", "Vijayawada", "5400", "240", "15.50", "CGST",
     "Ravi Kumar"],  # not a disbursement: skipped
    ["1000200030004002", "1", "2026-11-05", "LAP", "Vijayawada", "500000", "120", "18.00", "EFT DISBURSEMENT",
     "Asha Devi"],
]
DATE_HINT = "Use DD-MM-YYYY, for example 05-11-2026"


def header_labels(filename: str, data: bytes) -> list[str]:
    """The heading row as written in the file (app.services.tabular.read_table keeps only normalised names)."""
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook  # noqa: PLC0415 - only needed for Excel uploads

        try:
            wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        except Exception:  # noqa: BLE001 - read_table has already reported an unreadable file
            return []
        rows = wb.worksheets[0].iter_rows(values_only=True)
    else:
        try:
            body = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            body = data.decode("cp1252", errors="replace")
        try:
            dialect = csv.Sniffer().sniff(body[:4096], delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        rows = csv.reader(io.StringIO(body), dialect)
    for r in rows:
        if any(str(c).strip() for c in r if c is not None):
            return [str(c).strip() if c is not None else "" for c in r]
    return []


def column_map(labels: list[str]) -> dict[str, list[str]]:
    """field -> the file's columns that can feed it, best heading first (as written in the file)."""
    by_norm: dict[str, str] = {}
    for label in labels:
        by_norm.setdefault(norm_header(label), label)
    return {f: [by_norm[a] for a in aliases if a in by_norm] for f, aliases in COLUMNS.items()}


def missing_columns(cols: dict[str, list[str]]) -> list[str]:
    return [LABELS[f] for f in REQUIRED if not cols.get(f)]


# Headings that look like the rate but are not (Aham's process note, 12 Nov 2026: Transaction IRR = amount x tenure x rate)
NOT_THE_RATE = ("transaction irr", "irr")


def rate_hint(labels: list[str], missing: list[str]) -> str:
    """When the rate column is missing but the file has a Transaction IRR column, say why it is not used."""
    if LABELS["roi"] not in missing:
        return ""
    odd = [h for h in labels if norm_header(h) in NOT_THE_RATE]
    return (f" '{odd[0]}' is not read as the rate: Transaction IRR is the disbursed amount × tenure × rate of interest. "
            f"Add the rate of interest column ({LABELS['roi']}).") if odd else ""


def ref_text(v: Any) -> str | None:
    """The Disbursement Sr. no. as text: Excel gives 2.0 and some CSV exports write "2.0"; both are "2"."""
    ref = text(v, 200)
    return ref.split(".")[0] if ref and re.fullmatch(r"\d+\.0+", ref) else ref


def shown(v: Any) -> str:
    """A cell as the user sees it in the spreadsheet."""
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.strftime("%d-%m-%Y") if v.time() == datetime.min.time() else v.strftime("%d-%m-%Y %H:%M")
    if isinstance(v, date):
        return v.strftime("%d-%m-%Y")
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def number(v: Any) -> Decimal | None:
    """A number from a cell: 3000000, "30,00,000", "₹ 30,00,000", "Rs. 3000000", "9.5%". None when empty;
    ValueError when it is not a number."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if isinstance(v, bool):
        raise ValueError(v)
    if isinstance(v, (int, Decimal)):
        return Decimal(v)
    if isinstance(v, float):
        return Decimal(repr(v))
    s = re.sub(r"[\s,₹%]", "", str(v))
    s = re.sub(r"^(rs\.?|inr)", "", s, flags=re.IGNORECASE)
    if not re.fullmatch(r"[-+]?(\d+(\.\d*)?|\.\d+)", s):
        raise ValueError(v)
    try:
        return Decimal(s)
    except InvalidOperation:
        raise ValueError(v)


def exception_reason(tenure: Decimal | None, roi: Decimal | None) -> str | None:
    """Why a disbursement cannot be used in the IRR yet (missing, zero or negative tenure or ROI); None = usable."""
    out = []
    for name, v in (("Tenure", tenure), ("ROI", roi)):
        if v is None:
            out.append(f"{name} missing")
        elif v == 0:
            out.append(f"{name} is 0")
        elif v < 0:
            out.append(f"{name} is negative ({v.normalize():f})")
    return "; ".join(out) or None


def roi_problem(roi: Decimal) -> str | None:
    """A positive ROI that cannot be a yearly percentage (zero and negative ones are exceptions instead)."""
    if 0 < roi < 1:
        return ("Looks like a fraction, not a percentage. Enter 9.25 for 9.25% "
                "(in Excel, format the column as Number, not Percentage)")
    if roi >= 100:
        return "Too high for a rate of interest. Enter the rate as a percentage, for example 9.25"
    return None


def dedup_key(account: str, ref: str | None, day: date, amount: Decimal, *, branch_id: Any = None,
              customer: str | None = None) -> str:
    """Loan account + disbursement reference; without a reference, loan account + date + amount. A row with no loan
    account (Aham's register has some) is known by branch, date, amount and customer name; not by tenure or ROI, so a
    later upload that fills in a missing tenure replaces the row instead of adding it again."""
    if not account:
        parts = [str(branch_id), day.isoformat(), f"{amount.quantize(Decimal('0.01'))}",
                 " ".join((customer or "").upper().split())]
        return ("N|" + "|".join(parts))[:200]
    if ref:
        return f"R|{account}|{ref.upper()}"[:200]
    return f"D|{account}|{day.isoformat()}|{amount.quantize(Decimal('0.01'))}"[:200]


# Tenure headings that say their unit; any other tenure heading ("Tenure", "TENURE", "Tenor") follows the setting
TENURE_IN_YEARS = {"tenure in years", "tenure years", "tenure yrs", "loan tenure in years", "loan tenure years",
                   "tenor in years", "tenor years", "term years"}
TENURE_IN_MONTHS = {"tenure in months", "tenure months", "loan tenure months", "loan tenure in months",
                    "tenor months", "tenor in months", "tenure mths", "term months",
                    "loan period"}  # the Disbursement Register's, always in months
CLASS_NAMES = {"hl": "HL", "nhl": "NHL"}  # a product cell that is the class itself


def tenure_in_years(heading: str, default_unit: str) -> bool:
    h = norm_header(heading)
    if h in TENURE_IN_YEARS:
        return True
    if h in TENURE_IN_MONTHS:
        return False
    return default_unit == "years"


def rates_are_fractions(rows: list[dict[str, Any]], cols: dict[str, list[str]]) -> bool:
    """True when every rate in the file written as a plain number is below 1 (0.16 for 16%, or an Excel cell formatted
    as a percentage): the file gives rates as fractions. A text with a % sign ("17.50%") is a percentage as written and
    does not count either way. A file mixing 0.16 and 16 is not read as fractions; its rates below 1 stay row errors."""
    names = [norm_header(n) for n in cols.get("roi") or []]
    seen = False
    for row in rows:
        for name in names:
            v = row.get(name)
            if v in (None, ""):
                continue
            if isinstance(v, str) and "%" in v:
                break
            try:
                n = number(v)
            except ValueError:
                break
            if n is not None and n > 0:
                if n >= 1:
                    return False
                seen = True
            break
    return seen


@dataclass
class Lookups:
    branches: dict[str, tuple[Any, Any]]  # normalised branch name, code or register alias -> (branch id, region id)
    products: dict[str, str]  # product key -> HL | NHL
    today: date
    tenure_unit: str = "months"  # for a tenure heading that does not say its unit
    # txn_key of the "Txn DESC" values that count as disbursements (IRR settings)
    counted: frozenset[str] = frozenset(txn_key(t) for t in DEFAULT_COUNTED_TXNS)


@dataclass
class Parsed:
    records: list[dict] = field(default_factory=list)  # column values of the Disbursement table
    errors: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)  # how the file was read, when it is not the obvious way
    skipped: dict[str, list] = field(default_factory=dict)  # txn_key -> [Txn DESC as first written, rows]
    reversed_in_file: int = 0  # disbursements of this file excluded by a reversal row of this file
    # reversal rows whose disbursement is not in this file: {"row", "column", "account", "amount", "desc"}; the caller
    # looks for it among the disbursements saved before (unmatched_reversal is the row error when there is none)
    reversals: list[dict] = field(default_factory=list)

    @property
    def skipped_rows(self) -> int:
        return sum(n for _, n in self.skipped.values())


def skipped_note(skipped: dict[str, list]) -> str | None:
    """"50 rows are not counted as disbursements: Insurance Disbursement 14, CGST 12, …", most frequent first."""
    if not skipped:
        return None
    n = sum(c for _, c in skipped.values())
    kinds = ", ".join(f"{label} {c}" for label, c in sorted(skipped.values(), key=lambda x: (-x[1], x[0].casefold())))
    what = "rows are not counted as disbursements" if n > 1 else "row is not counted as a disbursement"
    return f"{n} {what}: {kinds}. Change this under IRR settings if Aham counts any of them."


def reversal_note(in_file: int, saved: int) -> str | None:
    n = in_file + saved
    if not n:
        return None
    where = " and ".join(p for p in (f"{in_file} in this file" if in_file else "",
                                     f"{saved} uploaded before" if saved else "") if p)
    return (f"{n} reversal row{'s are' if n > 1 else ' is'} not counted. Each excludes the disbursement with the same "
            f"loan code and amount ({where}), so it no longer counts in the IRR.")


def unmatched_reversal(rev: dict) -> dict:
    """The row error of a reversal that matches no disbursement, in the file or saved before."""
    return {"row": rev["row"], "column": rev["column"], "value": rev["account"],
            "message": f"Reversal ({rev['desc']}): no disbursement of loan {rev['account']} with the amount "
                       f"{rev['amount'].normalize():f} was found, in this file or uploaded before. Check the loan code "
                       "and the amount"}


def parse_register(rows: list[dict[str, Any]], cols: dict[str, list[str]], look: Lookups) -> Parsed:
    """Rows from app.services.tabular.read_table -> records to save and row errors. A row with any error is not saved;
    all its problems are reported at once."""
    out = Parsed()
    first_row_of: dict[str, int] = {}
    fractions = rates_are_fractions(rows, cols)
    tenure_heading = (cols.get("tenure") or [LABELS["tenure"]])[0]
    years = tenure_in_years(tenure_heading, look.tenure_unit)
    if fractions:
        out.notes.append(f"Every rate in '{(cols.get('roi') or [LABELS['roi']])[0]}' is below 1, so the rates are read "
                         "as fractions: 0.16 = 16%.")
    if years:
        out.notes.append(f"'{tenure_heading}' is read in years and kept in months (10 years = 120 months). Change this "
                         "under IRR settings if the register gives months.")
    no_account = 0
    reversals: list[dict] = []
    for row in rows:
        n = row["_row"]
        errs: list[dict] = []

        def cell(f: str) -> tuple[Any, str]:
            """(value, column heading in the file): the first non-empty of the columns that feed the field."""
            names = cols.get(f) or []
            for name in names:
                v = row.get(norm_header(name))
                if v not in (None, ""):
                    return v, name
            return None, names[0] if names else LABELS[f]

        def err(column: str, value: Any, message: str) -> None:
            errs.append({"row": n, "column": column, "value": shown(value), "message": message})

        # which transaction the row is: a disbursement, a reversal, or another row of the loan (skipped)
        v, col = cell("status")
        status = text(v, 200)
        if not status:
            err(col, v, "Empty. The transaction type is needed to know whether the row is a disbursement")
        elif not is_reversal(status) and txn_key(status) not in look.counted:
            label_count = out.skipped.setdefault(txn_key(status), [status, 0])
            label_count[1] += 1
            continue
        status = status[:50] if status else None

        v, col = cell("loan_account")
        account = (text(v, 200) or "").upper()
        if len(account) > 50:
            err(col, v, "Longer than 50 characters. Check that this is the loan account number")

        if status and is_reversal(status):
            # matched to its disbursement by loan code and amount; nothing else of the row is used
            if not account:
                err(col, v, "Empty. A reversal is matched to the disbursement it reverses by the loan code")
            account_col = col
            v, col = cell("amount")
            amount = None
            try:
                amount = number(v)
                if not amount or abs(amount) >= Decimal("1e14"):
                    err(col, v, "Enter the reversed amount in rupees, for example 3000000. A reversal is matched to "
                                "the disbursement it reverses by the loan code and this amount")
                    amount = None
            except ValueError:
                err(col, v, "Not a number. Enter the amount in rupees using digits only, for example 3000000")
            if errs:
                out.errors.extend(errs)
            else:
                reversals.append({"row": n, "column": account_col, "account": account, "desc": status,
                                  "amount": abs(amount).quantize(Decimal("0.01"))})
            continue

        v, col = cell("disbursement_ref")
        ref = ref_text(v)
        if ref and len(ref) > 50:
            err(col, v, "Longer than 50 characters. Check that this is the disbursement reference or tranche number")

        v, col = cell("disbursement_date")
        day = None
        if v is None:
            err(col, v, f"Empty. Enter the disbursement date. {DATE_HINT}")
        else:
            try:
                day = parse_date(v)
            except ValueError:
                err(col, v, f"Not a real date. {DATE_HINT}")
            if day and day > look.today:
                err(col, v, f"This date is after today ({look.today:%d-%m-%Y}). Check the day, month and year")
                day = None

        v, col = cell("product")
        product = text(v, 100)
        product_class = None
        if not product:
            err(col, v, "Empty. Enter the product, for example Home Loan or LAP")
        else:
            product_class = look.products.get(product_key(product)) or CLASS_NAMES.get(product_key(product))
            if not product_class:
                err(col, v, "This product is not in the product mapping. Add it as HL or NHL under IRR settings "
                            "(HR & Admin > IRR settings), then upload again")

        v, col = cell("branch")
        place = None
        if v is None:
            err(col, v, "Empty. Enter the branch code or name as in Organization")
        else:
            place = look.branches.get(norm_header(text(v, 200)))
            if not place:
                err(col, v, "No branch has this code or name. Use the branch code or name exactly as in "
                            "HR & Admin > Organization")

        v, col = cell("amount")
        amount = None
        try:
            amount = number(v)
            if amount is None:
                err(col, v, "Empty. Enter the disbursed amount in rupees, for example 3000000")
            elif amount <= 0:
                err(col, v, "Must be more than 0. A reversal is a row of its own, with a Txn DESC that says "
                            "reversal, and keeps the original row")
                amount = None
            elif amount >= Decimal("1e14"):
                err(col, v, "Too large for a disbursed amount. Enter the amount in rupees, for example 3000000")
                amount = None
        except ValueError:
            err(col, v, "Not a number. Enter the amount in rupees using digits only, for example 3000000")

        v, col = cell("tenure")
        tenure = None
        try:
            tenure = number(v)
            if tenure is not None and years:
                tenure *= 12
            if tenure is not None and abs(tenure) >= 1_000_000:
                err(col, v, "Too large for a tenure. Enter the tenure as a number, for example 240 months")
        except ValueError:
            err(col, v, "Not a number. Enter the tenure using digits only, for example 240 months or 20 years")

        v, col = cell("roi")
        roi = None
        try:
            roi = number(v)
            if roi is not None and fractions and not (isinstance(v, str) and "%" in v):
                roi *= 100
            problem = roi_problem(roi) if roi is not None and roi > 0 else None
            if problem:
                err(col, v, problem)
            elif roi is not None and roi <= -100:
                err(col, v, "Not a rate of interest. Enter the rate as a percentage, for example 9.25")
        except ValueError:
            err(col, v, "Not a number. Enter the rate as a percentage, for example 9.25")

        customer = text(cell("customer_name")[0], 200)
        if not errs:
            key = dedup_key(account, ref, day, amount, branch_id=place[0], customer=customer)
            if key in first_row_of:
                v, col = cell("loan_account")
                if not account:
                    err(col, v, f"Same branch, date, amount and customer as row {first_row_of[key]}, and no loan "
                                "account. Keep one row, or add the loan account numbers")
                elif ref:
                    err(col, v, f"Same loan account and disbursement reference as row {first_row_of[key]}. "
                                "Keep one of the two rows")
                else:
                    err(col, v, f"Same loan account, date and amount as row {first_row_of[key]}, and no "
                                "disbursement reference. Keep one row, or add the reference to tell the tranches apart")
            else:
                first_row_of[key] = n
        if errs:
            out.errors.extend(errs)
            continue
        no_account += not account
        out.records.append({
            "dedup_key": key, "loan_account": account, "disbursement_ref": ref, "disbursement_date": day,
            "product": product, "product_key": product_key(product), "product_class": product_class,
            "branch_id": place[0], "region_id": place[1], "amount": amount.quantize(Decimal("0.01")),
            "tenure_months": tenure, "roi": roi, "status": status, "excluded": False,
            "exception": exception_reason(tenure, roi), "customer_name": customer, "source_row": n,
        })
    # each reversal excludes one disbursement of the same loan code and amount: in this file first (the latest one),
    # else one saved before (the caller's part)
    for rev in reversals:
        hits = [r for r in out.records
                if not r["excluded"] and r["loan_account"] == rev["account"] and r["amount"] == rev["amount"]]
        if hits:
            hit = max(hits, key=lambda r: (r["disbursement_date"], r["source_row"]))
            hit.update(excluded=True, exception=None, status=rev["desc"])
            out.reversed_in_file += 1
        else:
            out.reversals.append(rev)
    note = skipped_note(out.skipped)
    if note:
        out.notes.append(note)
    if no_account:
        out.notes.append(f"{no_account} row{'s have' if no_account > 1 else ' has'} no loan account. They are kept and "
                         "known by branch, date, amount and customer, so uploading them again replaces them; "
                         "but if the loan account is added later, they would count twice.")
    return out
