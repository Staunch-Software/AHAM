"""Weighted average IRR through the API: the register upload, both reports, detail, reconciliation, exceptions,
settings, exports and the data scope. The formula itself is tested in test_irr_calc.py."""
import csv
import io

import pytest_asyncio
from openpyxl import Workbook, load_workbook
from sqlalchemy import select

from tests.conftest import as_, make_company

# The headings of Aham's Disbursement Register export (made-up values; the real export has many more columns)
HEADER = ("LOAN CODE,Disbursement Sr. no.,Disbursement / Reversal Date,Scheme GROUP Name,Branch Name,"
          "Disbursement / Reversal Amount,Loan Period,Interest Rate,Txn DESC,BORNAME\n")
REGISTER_HEADINGS = HEADER.strip().split(",")
# B1 = Branch One (region One), B2 = Branch Two (region One), B3 = Branch Three (region Two)
REGISTER = HEADER + (
    "HLA,1,2026-11-05,Home Loan,B1,3000000,240,9,DISBURSEMENT TXN,A\n"  # Aham's example with HLB: 13.03
    "HLB,1,2026-11-05,Home Loan,Branch One,500000,60,12,EFT DISBURSEMENT,B\n"
    "HLC,1,2026-11-02,Home Loan,B3,1000000,120,10,DISBURSEMENT TXN,C\n"
    "HLA,2,2026-10-15,Home Loan,B1,1000000,240,9,DISBURSEMENT TXN,A\n"  # second tranche of HLA, last month
    "HLD,,2026-03-31,Home Loan,B2,2000000,180,8.5,DISBURSEMENT TXN,D\n"  # last financial year
    "HLE,1,2026-11-05,Home Loan,B1,900000,240,7,DISBURSEMENT TXN,E\n"  # excluded: reversed by the next row
    "HLE,2,2026-11-05,Home Loan,B1,900000,240,7,DISBURSEMENT REVERSAL,E\n"
    "HLF,1,2026-11-05,Home Loan,B2,700000,,9.5,EFT DISBURSEMENT,F\n"  # exception: no tenure
    "LAP1,1,2026-11-05,LAP,B1,500000,60,12,DISBURSEMENT TXN,G\n"
    "LAP2,1,2026-11-03,Loan Against Property,B3,800000,84,13,DISBURSEMENT TXN,H\n"
)
SUMMARY_KEYS = ("rows", "skipped", "new", "replaced", "excluded", "exceptions", "errors", "no_account")


def _summary(*values: int) -> dict:
    return dict(zip(SUMMARY_KEYS, values, strict=True))
DAY = "2026-11-05"


def _file(text: str, name: str = "register.csv") -> dict:
    return {"file": (name, text.encode(), "text/csv")}


async def _upload(client, h, text=REGISTER, dry=False, name="register.csv"):
    return await client.post("/api/v1/irr/disbursements", headers=h, files=_file(text, name),
                             data={"dry_run": str(dry).lower()})


@pytest_asyncio.fixture
async def loaded(client):
    t = await make_company()
    r = await _upload(client, await as_(client, t, "mis"))
    assert r.status_code == 200, r.text
    return t


def _rows(body) -> dict:
    return {r["label"]: r for r in body["rows"]}


async def test_dry_run_saves_nothing_then_upload_and_reupload_never_double_counts(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    dry = await _upload(client, mis, dry=True)
    assert dry.status_code == 200, dry.text
    # 10 rows: 9 disbursements and the reversal of HLE, which is not saved
    assert dry.json()["summary"] == _summary(10, 0, 9, 0, 1, 1, 0, 0)
    assert dry.json()["columns"]["Disbursement / Reversal Amount"] == "Disbursement / Reversal Amount"
    assert (await client.get("/api/v1/irr/uploads", headers=mis)).json() == []
    rep = (await client.get(f"/api/v1/irr/report?as_of={DAY}&level=company", headers=mis)).json()
    assert rep["total"]["periods"]["YTD"]["records"] == 0 and rep["total"]["periods"]["YTD"]["irr"] is None

    first = (await _upload(client, mis)).json()
    assert first["summary"]["new"] == 9 and first["batch_id"]
    again = (await _upload(client, mis)).json()
    assert again["summary"] == _summary(10, 0, 0, 9, 1, 1, 0, 0)
    hist = (await client.get("/api/v1/irr/uploads", headers=mis)).json()
    assert len(hist) == 2 and hist[0]["summary"]["replaced"] == 9
    rep = (await client.get(f"/api/v1/irr/report?as_of={DAY}&level=company", headers=mis)).json()
    assert rep["total"]["periods"]["YTD"] == {"records": 4, "irr": 11.24, "amount": 5500000.0}


async def test_report_today_month_year_by_branch(client, loaded):
    h = await as_(client, loaded, "pm")
    r = await client.get(f"/api/v1/irr/report?as_of={DAY}&product=HL&level=branch", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    rows = _rows(body)
    assert list(rows) == ["Branch One", "Branch Two", "Branch Three"]  # region One first, then region Two
    b1 = rows["Branch One"]["periods"]
    assert (b1["TD"]["records"], b1["TD"]["irr"]) == (2, 13.03)  # Aham's example
    assert (b1["MTD"]["records"], b1["MTD"]["irr"]) == (2, 13.03)
    assert (b1["YTD"]["records"], b1["YTD"]["irr"]) == (3, 11.11)  # HLA's two tranches are two rows
    b2 = rows["Branch Two"]["periods"]
    assert b2["YTD"] == {"records": 0, "irr": None, "amount": 0.0}  # HLD is last year, HLF an exception
    b3 = rows["Branch Three"]["periods"]
    assert b3["TD"]["irr"] is None and b3["MTD"]["irr"] == 10.0
    total = body["total"]
    assert total["label"] == "Company total"
    assert [(total["periods"][p]["records"], total["periods"][p]["irr"]) for p in ("TD", "MTD", "YTD")] == [
        (2, 13.03), (3, 12.76), (4, 11.24)]  # from the rows (MTD: 8,040 lakh-months / (45 lakh x 140)), not the rows above
    assert body["open_exceptions"] == {"TD": 1, "MTD": 1, "YTD": 1}
    assert body["periods"]["YTD"] == {"from": "2026-04-01", "to": DAY, "label": "Year to date (YTD)"}
    # region level and the default day (the latest disbursement)
    reg = (await client.get("/api/v1/irr/report?product=NHL&level=region", headers=h)).json()
    assert reg["as_of"] == DAY
    assert {k: v["periods"]["MTD"]["irr"] for k, v in _rows(reg).items()} == {"Region One": 12.0, "Region Two": 13.0}
    assert reg["total"]["periods"]["MTD"]["irr"] == 13.18


async def test_financial_year_boundary_31_march_and_1_april(client, loaded):
    h = await as_(client, loaded, "admin")
    mar = (await client.get("/api/v1/irr/report?as_of=2026-03-31&level=company", headers=h)).json()
    assert mar["total"]["periods"]["YTD"]["records"] == 1 and mar["total"]["periods"]["YTD"]["irr"] == 8.5
    apr = (await client.get("/api/v1/irr/report?as_of=2026-04-01&level=company", headers=h)).json()
    assert apr["total"]["periods"]["YTD"]["records"] == 0 and apr["total"]["periods"]["YTD"]["irr"] is None


async def test_month_by_product(client, loaded):
    h = await as_(client, loaded, "bizm")
    body = (await client.get(f"/api/v1/irr/report/month-by-product?as_of={DAY}&level=region", headers=h)).json()
    rows = _rows(body)
    assert rows["Region One"]["classes"]["HL"]["irr"] == 13.03 and rows["Region One"]["classes"]["NHL"]["irr"] == 12.0
    assert rows["Region Two"]["classes"]["HL"]["records"] == 1 and rows["Region Two"]["classes"]["NHL"]["irr"] == 13.0
    assert body["total"]["classes"]["HL"] == {"records": 3, "irr": 12.76, "amount": 4500000.0}
    assert body["total"]["classes"]["NHL"]["irr"] == 13.18 and body["open_exceptions"] == 1


async def test_row_errors_are_exact_and_file_problems_are_named(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    # case, spaces and punctuation of a heading do not matter
    bad = (HEADER.replace("Disbursement / Reversal Amount", "DISBURSEMENT/REVERSAL AMOUNT") +
           "OK1,1,2026-11-01,Home Loan,B1,100000,120,9,DISBURSEMENT TXN,\n" * 1 +
           "OK2,1,2026-11-01,Home Loan,B1,100000,120,9,DISBURSEMENT TXN,\n"
           "OK3,1,2026-11-01,Home Loan,B1,100000,120,9,DISBURSEMENT TXN,\n"
           "OK4,1,2026-11-01,Home Loan,B1,100000,120,9,DISBURSEMENT TXN,\n"
           "OK5,1,2026-11-01,Home Loan,B1,100000,120,9,DISBURSEMENT TXN,\n"
           "BAD1,1,31/02/2026,Home Loan,B1,100000,120,9,DISBURSEMENT TXN,\n"  # row 7
           "BAD2,1,2026-11-01,Gold Loan,Nowhere,\"30,00,000\",240,950,DISBURSEMENT TXN,\n")  # row 8
    r = await _upload(client, mis, bad, dry=True)
    assert r.status_code == 200, r.text
    errs = r.json()["errors"]
    assert errs[0] == {"row": 7, "column": "Disbursement / Reversal Date", "value": "31/02/2026",
                       "message": "Not a real date. Use DD-MM-YYYY, for example 05-11-2026"}
    row8 = {e["column"]: e for e in errs if e["row"] == 8}
    assert set(row8) == {"Scheme GROUP Name", "Branch Name", "Interest Rate"}  # "30,00,000" is a fine amount
    assert row8["Branch Name"]["value"] == "Nowhere" and "HR & Admin > Organization" in row8["Branch Name"]["message"]
    assert row8["Interest Rate"]["message"] == (
        "Too high for a rate of interest. Enter the rate as a percentage, for example 9.25")
    assert r.json()["summary"]["errors"] == 2 and r.json()["summary"]["new"] == 5
    assert r.json()["columns"]["Disbursement / Reversal Amount"] == "DISBURSEMENT/REVERSAL AMOUNT"

    # the old template's headings are not read any more
    old = ("Loan account number,Disbursement reference,Disbursement date,Product,Branch,Disbursed amount,"
           "Tenure in months,ROI %,Status,Customer name\nHLA,1,05-11-2026,Home Loan,B1,3000000,240,9,Disbursed,A\n")
    missing = await _upload(client, mis, old)
    assert missing.status_code == 422
    assert missing.json()["detail"] == (
        "Missing columns: LOAN CODE, Disbursement Sr. no., Disbursement / Reversal Date, Scheme GROUP Name, Branch Name, "
        "Disbursement / Reversal Amount, Loan Period, Interest Rate, Txn DESC. This upload expects Aham's Disbursement "
        "Register export, with its headings as they are. Columns found in the file: 'Loan account number', "
        "'Disbursement reference', 'Disbursement date', 'Product', 'Branch', 'Disbursed amount', 'Tenure in months', "
        "'ROI %', 'Status', 'Customer name'. Download the template for the expected headings.")
    # only "Interest Rate" is the rate: not the register's other rate columns, nor "Transaction IRR" (Aham's process
    # note: that is amount × tenure × rate)
    no_rate = HEADER.replace("Interest Rate", "CURRENT Interest Rate,Sanction Interest Rate,Transaction IRR")
    tirr = await _upload(client, mis, no_rate + "X,1,2026-11-01,LAP,B1,100000,60,12,12,72000000,DISBURSEMENT TXN,\n")
    assert tirr.status_code == 422
    assert tirr.json()["detail"] == (
        "Missing column: Interest Rate. This upload expects Aham's Disbursement Register export, with its headings as "
        "they are. Columns found in the file: 'LOAN CODE', 'Disbursement Sr. no.', 'Disbursement / Reversal Date', "
        "'Scheme GROUP Name', 'Branch Name', 'Disbursement / Reversal Amount', 'Loan Period', 'CURRENT Interest Rate', "
        "'Sanction Interest Rate', 'Transaction IRR', 'Txn DESC', 'BORNAME'. 'Transaction IRR' is not read as the "
        "rate: Transaction IRR is the disbursed amount × tenure × rate of interest. Add the rate of interest column "
        "(Interest Rate). Download the template for the expected headings.")
    both = await _upload(client, mis, HEADER.replace("Interest Rate", "Interest Rate,Transaction IRR") +
                         "X,1,2026-11-01,LAP,B1,100000,60,12,72000000,DISBURSEMENT TXN,\n", dry=True)
    assert both.status_code == 200 and both.json()["errors"] == [] and both.json()["summary"]["new"] == 1  # the rate
    assert (await _upload(client, mis, "x", name="register.pdf")).status_code == 422
    assert "no disbursements" in (await _upload(client, mis, HEADER)).json()["detail"]
    assert (await client.get("/api/v1/irr/uploads", headers=mis)).json() == []  # nothing saved by any of these


async def test_xlsx_upload_and_template(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    tpl = await client.get("/api/v1/irr/disbursements/template?format=xlsx", headers=mis)
    assert tpl.status_code == 200
    ws = load_workbook(io.BytesIO(tpl.content)).active
    assert [c.value for c in ws[1]] == REGISTER_HEADINGS and len(REGISTER_HEADINGS) == 10
    assert [ws[f"I{n}"].value for n in (2, 3, 4)] == ["DISBURSEMENT TXN", "CGST", "EFT DISBURSEMENT"]
    ws["D2"] = ws["D3"] = "Home Loan"  # the template's example scheme is not mapped in this company
    ws["E2"], ws["E3"], ws["E4"] = "B1", "B1", "B2"  # nor are its example branches there
    buf = io.BytesIO()
    ws.parent.save(buf)
    r = await client.post("/api/v1/irr/disbursements", headers=mis, files={"file": ("reg.xlsx", buf.getvalue(), "application/octet-stream")})
    assert r.status_code == 200, r.text
    assert r.json()["summary"] == _summary(3, 1, 2, 0, 0, 0, 0, 0)  # the CGST row is skipped
    assert r.json()["notes"] == ["1 row is not counted as a disbursement: CGST 1. Change this under IRR settings if "
                                 "Aham counts any of them."]
    d = (await client.get("/api/v1/irr/detail?as_of=2026-11-05&period=TD", headers=mis)).json()
    assert [i["loan_account"] for i in d["items"]] == ["1000200030004001"]  # the 16-digit loan code as written
    csv_tpl = await client.get("/api/v1/irr/disbursements/template?format=csv", headers=mis)
    lines = list(csv.reader(io.StringIO(csv_tpl.content.decode("utf-8-sig"))))
    assert lines[0] == REGISTER_HEADINGS and len(lines) == 4


async def test_scope_and_permissions(client, loaded):
    t = loaded
    bm = await as_(client, t, "bm1")
    rep = (await client.get(f"/api/v1/irr/report?as_of={DAY}", headers=bm)).json()
    assert list(_rows(rep)) == ["Branch One"] and rep["total"]["label"] == "Total"
    assert rep["total"]["periods"]["MTD"]["irr"] == 13.03  # Branch One only
    other = await client.get(f"/api/v1/irr/detail?as_of={DAY}&period=YTD&branch_id={t['b3']}", headers=bm)
    assert other.status_code == 403 and other.json()["detail"]["code"] == "out_of_scope"  # another branch: refused
    rm = await as_(client, t, "rm1")
    assert list(_rows((await client.get(f"/api/v1/irr/report?as_of={DAY}", headers=rm)).json())) == ["Branch One", "Branch Two"]
    for key in ("caller1", "so1", "master", "monitor"):
        h = await as_(client, t, key)
        assert (await client.get("/api/v1/irr/report", headers=h)).status_code == 403, key
    for key in ("bm1", "pm"):
        h = await as_(client, t, key)
        assert (await _upload(client, h, dry=True)).status_code == 403
        assert (await client.put("/api/v1/irr/settings", headers=h, json={})).status_code == 403


async def test_detail_and_exports(client, loaded):
    t = loaded
    h = await as_(client, t, "mis")
    q = f"as_of={DAY}&period=YTD&product=HL&branch_id={t['b1']}"
    d = (await client.get(f"/api/v1/irr/detail?{q}&page_size=2", headers=h)).json()
    assert d["total"] == 3 and len(d["items"]) == 2
    assert d["totals"] == {"records": 3, "amount": 4500000.0, "tenure": 540.0, "average_tenure": 180.0,
                           "denominator": 810000000.0, "weighted_roi": 9000000000.0, "irr": 11.11}
    first = d["items"][0]
    # BRD section 9: each row also shows its weight, amount x its own tenure (for audit; not the IRR's denominator)
    assert first["loan_account"] == "HLA" and first["weighted_roi"] == 2160000000.0 and first["weight"] == 240000000.0
    nhl = (await client.get(f"/api/v1/irr/detail?as_of={DAY}&period=YTD&product=NHL&branch_id={loaded['b1']}",
                            headers=h)).json()
    assert [i["loan_account"] for i in nhl["items"]] == ["LAP1"]  # one product at a time, never HL and NHL together
    assert (await client.get(f"/api/v1/irr/detail?as_of={DAY}&product=ALL", headers=h)).status_code == 422

    out = await client.get(f"/api/v1/irr/detail?{q}&format=csv", headers=h)
    assert out.headers["content-type"].startswith("text/csv") and "attachment" in out.headers["content-disposition"]
    lines = list(csv.reader(io.StringIO(out.content.decode("utf-8-sig"))))
    assert lines[0][:3] == ["LOAN CODE", "Disbursement Sr. no.", "Disbursement / Reversal Date"] and len(lines) == 4
    assert lines[0][8:11] == ["Disbursement / Reversal Amount (₹)", "Loan Period (months)", "Interest Rate (%)"]
    assert lines[1][:3] == ["HLA", "2", "15-10-2026"] and lines[1][-1] == "2160000000"

    x = await client.get(f"/api/v1/irr/report?as_of={DAY}&format=xlsx", headers=h)
    ws = load_workbook(io.BytesIO(x.content)).active
    header = [c.value for c in ws[1]]
    assert header[:6] == ["Branch code", "Branch", "Region", "For the day (TD): Number of disbursements",
                          "For the day (TD): Volume (₹ Lakhs)", "For the day (TD): Weighted average IRR (%)"]
    last = [c.value for c in ws[ws.max_row]]
    assert last[1] == "Company total" and last[3] == 2 and last[5] == 13.03 and last[4] > 0
    c = await client.get(f"/api/v1/irr/report/month-by-product?as_of={DAY}&level=company&format=csv", headers=h)
    row = list(csv.reader(io.StringIO(c.content.decode("utf-8-sig"))))[1]
    assert [row[0], row[1], row[3], row[4], row[6]] == ["Company total", "3", "12.76", "2", "13.18"] and float(row[2]) > 0 and float(row[5]) > 0


async def test_exceptions_are_listed_corrected_with_audit_then_counted(client, loaded):
    from app.core.db import SessionLocal
    from app.models import AuditLog

    t = loaded
    mis, bm = await as_(client, t, "mis"), await as_(client, t, "bm1")
    ex = (await client.get("/api/v1/irr/exceptions", headers=mis)).json()
    assert ex["total"] == 1 and ex["items"][0]["loan_account"] == "HLF" and ex["items"][0]["problem"] == "Tenure missing"
    out = await client.get("/api/v1/irr/exceptions?format=csv", headers=mis)
    head = next(csv.reader(io.StringIO(out.content.decode("utf-8-sig"))))
    assert head == ["LOAN CODE", "Disbursement Sr. no.", "Disbursement / Reversal Date", "Branch Name", "Region",
                    "Scheme GROUP Name", "Disbursement / Reversal Amount (₹)", "Loan Period (months)",
                    "Interest Rate (%)", "Problem", "Corrected on"]
    eid = ex["items"][0]["id"]
    assert (await client.patch(f"/api/v1/irr/exceptions/{eid}", headers=bm, json={"tenure_months": 240})).status_code == 403
    assert (await client.patch(f"/api/v1/irr/exceptions/{eid}", headers=mis, json={"tenure_months": 0})).status_code == 422
    r = await client.patch(f"/api/v1/irr/exceptions/{eid}", headers=mis, json={"tenure_months": 240})
    assert r.status_code == 200 and r.json()["problem"] is None and r.json()["corrected_at"]
    rep = (await client.get(f"/api/v1/irr/report?as_of={DAY}", headers=mis)).json()
    assert _rows(rep)["Branch Two"]["periods"]["TD"] == {"records": 1, "irr": 9.5, "amount": 700000.0}
    assert rep["open_exceptions"]["TD"] == 0
    assert (await client.get("/api/v1/irr/exceptions?status=corrected", headers=mis)).json()["total"] == 1
    async with SessionLocal() as s:
        log = (await s.execute(select(AuditLog).where(AuditLog.action == "irr.exception.correct",
                                                      AuditLog.entity_id == eid))).scalar_one()
    assert log.details["old"]["tenure_months"] is None and log.details["new"]["tenure_months"] == 240.0
    # the next upload of the same row wins again (latest upload wins)
    await _upload(client, mis)
    assert (await client.get("/api/v1/irr/exceptions", headers=mis)).json()["total"] == 1


async def test_settings_mapping_bands_and_reclassify(client, loaded):
    t = loaded
    admin = await as_(client, t, "admin")
    s = (await client.get("/api/v1/irr/settings", headers=admin)).json()
    branch_aliases = s.pop("branch_aliases")
    assert s == {"product_map": {"Home Loan": "HL", "LAP": "NHL", "Loan Against Property": "NHL"}, "bands": {},
                 "fy_start_month": 4, "decimals": 2, "tenure_unit": "years",
                 "counted_txns": ["DISBURSEMENT TXN", "EFT DISBURSEMENT"]}
    assert branch_aliases["Vizag"] == "Visakhapatnam"  # Aham's spellings, kept even though this company lacks those branches
    s["branch_aliases"] = branch_aliases
    bad = {**s, "product_map": {"Home Loan": "HL", "home-loan": "NHL"}}
    assert (await client.put("/api/v1/irr/settings", headers=admin, json=bad)).status_code == 422
    assert (await client.put("/api/v1/irr/settings", headers=admin,
                             json={**s, "bands": {"HL": {"min": 12, "max": 9}}})).status_code == 422
    new = {**s, "product_map": {**s["product_map"], "Gold Loan": "NHL"}, "bands": {"HL": {"min": 9.5, "max": 12}},
           "decimals": 3}
    r = await client.put("/api/v1/irr/settings", headers=admin, json=new)
    assert r.status_code == 200 and r.json()["reclassified"] == 0
    rep = (await client.get(f"/api/v1/irr/report?as_of={DAY}", headers=admin)).json()
    assert _rows(rep)["Branch One"]["periods"]["YTD"]["irr"] == 11.111 and _rows(rep)["Branch One"]["flags"] == ["TD", "MTD"]
    assert "Branch One, For the day (TD): 13.029% is above the expected HL range of 9.500% to 12.000%" in rep["warnings"]
    gold = HEADER + "GL1,1,2026-11-04,gold loan,B1,100000,12,15,DISBURSEMENT TXN,\n"
    assert (await _upload(client, await as_(client, t, "mis"), gold)).json()["summary"]["errors"] == 0
    # LAP moves to HL: the rows already uploaded follow
    r = await client.put("/api/v1/irr/settings", headers=admin, json={**new, "product_map": {**new["product_map"], "LAP": "HL"}})
    assert r.json()["reclassified"] == 1
    nhl = (await client.get(f"/api/v1/irr/report?as_of={DAY}&product=NHL&level=company", headers=admin)).json()
    assert nhl["total"]["periods"]["MTD"]["records"] == 2  # Loan Against Property + Gold Loan


async def test_reconciliation_totals_agree(client, loaded):
    h = await as_(client, loaded, "mis")
    r = (await client.get("/api/v1/irr/reconciliation?date_from=2026-04-01&date_to=2026-11-05", headers=h)).json()
    tot = r["total"]  # HL (the default): HL and NHL are never added together
    assert (tot["rows"], tot["included"], tot["excluded"], tot["exceptions"]) == (6, 4, 1, 1)
    assert (tot["amount"], tot["average_tenure"], tot["irr"]) == (5500000.0, 165.0, 11.24)
    assert (await client.get("/api/v1/irr/reconciliation?product=ALL", headers=h)).status_code == 422
    assert all(c["ok"] for c in r["checks"]), r["checks"]
    assert sum(b["rows"] for b in r["branches"]) == sum(x["rows"] for x in r["regions"]) == tot["rows"]
    default = (await client.get("/api/v1/irr/reconciliation", headers=h)).json()
    assert (default["from"], default["to"]) == ("2026-11-01", DAY)
    x = await client.get("/api/v1/irr/reconciliation?date_from=2026-04-01&date_to=2026-11-05&format=xlsx", headers=h)
    ws = load_workbook(io.BytesIO(x.content)).active
    lines = [[c.value for c in row] for row in ws.iter_rows(min_row=2)]
    assert next(v for v in lines if v[0] == "Company") == ["Company", None, "Company total", None, 6, 4, 1, 1,
                                                           5500000, 165, 11.24]
    assert [v[2] for v in lines if v[0] in ("Month", "Year to date")] == ["Oct 2026", "Nov 2026", "Year to date (from 01-04-2026)"]


async def test_year_to_date_equals_the_sum_of_its_months(client, loaded):
    # BRD 6, YTD validation: the year's rows, amount, tenures and Transaction IRR against the sum of the months
    h = await as_(client, loaded, "mis")
    r = (await client.get(f"/api/v1/irr/reconciliation?date_to={DAY}", headers=h)).json()
    check = next(c for c in r["checks"] if c["name"].startswith("Year to date"))
    assert check == {"name": "Year to date (01-04-2026 to 05-11-2026) = sum of its months", "ok": True,
                     "detail": "Rows, amounts, tenures and Transaction IRR agree"}
    months, year = r["months"], r["year"]
    assert [m["label"] for m in months] == ["Oct 2026", "Nov 2026"]  # HLD (31 Mar) is last financial year
    assert [m["included"] for m in months] == [1, 3] and year["included"] == 4  # HLA's tranches: one in each month
    assert sum(m["tenure"] for m in months) == year["tenure"] == 660
    assert sum(m["weighted_roi"] for m in months) == year["weighted_roi"] == 10_200_000_000
    # the denominator is the year's amount x the year's average tenure, not the sum of the months'
    assert year["denominator"] == 5_500_000 * 165 and sum(m["denominator"] for m in months) == 240_000_000 + 630_000_000
    assert (year["average_tenure"], year["irr"]) == (165.0, 11.24)
    hl = (await client.get(f"/api/v1/irr/reconciliation?date_to={DAY}&product=NHL", headers=h)).json()
    assert [m["label"] for m in hl["months"]] == ["Nov 2026"] and all(c["ok"] for c in hl["checks"])


# Aham's older "HL and NHL Data" sheet (16 Nov 2026): it is not the Disbursement Register export, so it is refused
OLD_AHAM_SHEET = ("UNIQUE ID,location,region,NAME,Date,Month OF DISB,DATE OF DISB,DISBURSED AMOUNT,HL/NHL,TENURE,"
                  "interest,PRODUCT WITH TENURE\n"
                  "AP/X/0001,Branch One,AP,Asha,05-11-2026,01-11-2026,2026-2027,3000000,HL,20,0.09,5400000\n")


async def test_old_aham_sheet_is_refused_naming_the_register_headings(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    r = await _upload(client, mis, OLD_AHAM_SHEET, dry=True)
    assert r.status_code == 422
    assert r.json()["detail"] == (
        "Missing columns: LOAN CODE, Disbursement Sr. no., Disbursement / Reversal Date, Scheme GROUP Name, Branch Name, "
        "Disbursement / Reversal Amount, Loan Period, Interest Rate, Txn DESC. This upload expects Aham's Disbursement "
        "Register export, with its headings as they are. Columns found in the file: 'UNIQUE ID', 'location', 'region', "
        "'NAME', 'Date', 'Month OF DISB', 'DATE OF DISB', 'DISBURSED AMOUNT', 'HL/NHL', 'TENURE', 'interest', "
        "'PRODUCT WITH TENURE'. Download the template for the expected headings.")
    assert (await client.get("/api/v1/irr/uploads", headers=mis)).json() == []


# The row checks kept from before, with the register's headings: branch spellings of the register, rates as
# fractions (and some as text with a % sign), a product cell that is the class itself, rows without a loan code.
CHECK_ROWS = (
    "AP0001,1,2026-11-05,HL,BR ONE TOWN,3000000,240,0.09,DISBURSEMENT TXN,Asha\n"  # Aham's loan A
    ",1,2026-11-05,hl,Branch One,500000,60,0.12,DISBURSEMENT TXN,Bala\n"  # loan B, no loan code
    "AP0003,1,2026-11-03,nhl,Branch Three,800000,84,12.50%,EFT DISBURSEMENT,Chitra\n"  # NHL, rate as "12.50%"
)


async def test_register_row_checks_branch_spellings_fractions_and_rows_without_a_loan_code(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    # their spelling of the branch is not known yet
    r = await _upload(client, mis, HEADER + CHECK_ROWS, dry=True)
    assert r.status_code == 200, r.text
    assert [(e["row"], e["column"], e["value"]) for e in r.json()["errors"]] == [(2, "Branch Name", "BR ONE TOWN")]
    s = (await client.get("/api/v1/irr/settings", headers=mis)).json()
    bad = {**s, "branch_aliases": {**s["branch_aliases"], "BR ONE TOWN": "Nowhere"}}
    assert "No branch has this name or code: 'BR ONE TOWN' → 'Nowhere'" in (
        await client.put("/api/v1/irr/settings", headers=mis, json=bad)).json()["detail"]
    r = await client.put("/api/v1/irr/settings", headers=mis,
                         json={**s, "branch_aliases": {**s["branch_aliases"], "BR ONE TOWN": "Branch One"}})
    assert r.status_code == 200, r.text

    body = (await _upload(client, mis, HEADER + CHECK_ROWS)).json()
    assert body["errors"] == []
    assert body["summary"] == _summary(3, 0, 3, 0, 0, 0, 0, 1)
    assert body["columns"]["LOAN CODE"] == "LOAN CODE" and body["columns"]["Interest Rate"] == "Interest Rate"
    assert len(body["notes"]) == 2 and "0.16 = 16%" in body["notes"][0]  # no "in years": Loan Period is months
    assert "1 row has no loan account" in body["notes"][1]
    # fractions give the same IRR as percentages: Aham's example, 13.03%
    rep = (await client.get("/api/v1/irr/report?as_of=2026-11-05&level=company", headers=mis)).json()
    assert rep["total"]["periods"]["TD"] == {"records": 2, "irr": 13.03, "amount": 3500000.0}
    d = (await client.get("/api/v1/irr/detail?as_of=2026-11-05&period=TD", headers=mis)).json()
    assert (d["totals"]["tenure"], d["totals"]["average_tenure"]) == (300.0, 150.0)
    assert sorted((i["loan_account"], i["roi"]) for i in d["items"]) == [("", 12.0), ("AP0001", 9.0)]
    nhl = (await client.get("/api/v1/irr/report?as_of=2026-11-05&level=company&product=NHL", headers=mis)).json()
    assert nhl["total"]["periods"]["MTD"]["irr"] == 12.5  # "12.50%" is 12.5%, not 1250%

    # uploading it again replaces every row, the one without a loan code too
    again = (await _upload(client, mis, HEADER + CHECK_ROWS, dry=True)).json()["summary"]
    assert (again["new"], again["replaced"]) == (0, 3)
    # the same row twice without a loan code is a row error
    line = CHECK_ROWS.splitlines()[1] + "\n"
    twice = await _upload(client, mis, HEADER + line + line, dry=True)
    assert twice.json()["errors"][0]["message"].startswith("Same branch, date, amount and customer as row 2")
    # a file mixing 0.16 and 16 is not read as fractions: its 0.16 stays a row error
    mixed = await _upload(client, mis, HEADER + "M1,1,2026-11-05,HL,Branch One,100000,120,0.16,DISBURSEMENT TXN,D\n"
                                                "M2,1,2026-11-05,HL,Branch One,100000,120,16,DISBURSEMENT TXN,E\n",
                          dry=True)
    assert [(e["row"], e["column"]) for e in mixed.json()["errors"]] == [(2, "Interest Rate")]


# One loan's rows as the register lists them: the disbursement, then insurance, GST and fees (made-up values)
LOAN_ROWS = (
    "L100,1,2026-11-05,Home Loan,B1,2000000,240,15,DISBURSEMENT TXN,P\n"
    "L100,2,2026-11-05,Home Loan,B1,30000,240,15,Insurance Disbursement,P\n"
    "L100,3,2026-11-05,Home Loan,B1,2700,240,15,CGST,P\n"
    "L100,4,2026-11-05,Home Loan,B1,2700,240,15,SGST,P\n"
    "L100,5,2026-11-05,Home Loan,B1,-500,240,15,FEES AND CHARGES - ADJUST,P\n"  # odd values: never checked
    "L200,1,2026-11-05,LAP,B1,1000000,120,18,eft  disbursement,Q\n"  # any case, any spacing
    "L200,2,2026-11-05,Unknown scheme,Nowhere,20000,,,Insurance Disbursement,Q\n"
    "L200,3,2026-11-05,LAP,B1,1800,120,18,CGST,Q\n"
)


async def test_insurance_gst_and_fees_rows_are_skipped_and_counted(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    body = (await _upload(client, mis, HEADER + LOAN_ROWS)).json()
    assert body["errors"] == []
    assert body["summary"] == _summary(8, 6, 2, 0, 0, 0, 0, 0)
    assert body["notes"] == ["6 rows are not counted as disbursements: CGST 2, Insurance Disbursement 2, FEES AND "
                             "CHARGES - ADJUST 1, SGST 1. Change this under IRR settings if Aham counts any of them."]
    hl = (await client.get("/api/v1/irr/report?as_of=2026-11-05&level=company", headers=mis)).json()
    assert hl["total"]["periods"]["TD"] == {"records": 1, "irr": 15.0, "amount": 2000000.0}  # the disbursement only
    d = (await client.get("/api/v1/irr/detail?as_of=2026-11-05&period=TD&product=NHL", headers=mis)).json()
    assert [(i["loan_account"], i["disbursement_ref"]) for i in d["items"]] == [("L200", "1")]


async def test_counting_insurance_disbursement_under_settings(client):
    t = await make_company()
    admin, mis = await as_(client, t, "admin"), await as_(client, t, "mis")
    s = (await client.get("/api/v1/irr/settings", headers=admin)).json()
    for bad in ([], ["DISBURSEMENT TXN", "disbursement  txn"], ["DISBURSEMENT TXN", "DISBURSEMENT REVERSAL"], [" "]):
        r = await client.put("/api/v1/irr/settings", headers=admin, json={**s, "counted_txns": bad})
        assert r.status_code == 422, bad
    r = await client.put("/api/v1/irr/settings", headers=admin,
                         json={**s, "counted_txns": [*s["counted_txns"], "  Insurance   Disbursement "]})
    assert r.status_code == 200, r.text
    assert (await client.get("/api/v1/irr/settings", headers=mis)).json()["counted_txns"] == [
        "DISBURSEMENT TXN", "EFT DISBURSEMENT", "Insurance Disbursement"]
    body = (await _upload(client, mis, HEADER + LOAN_ROWS, dry=True)).json()
    # L200's insurance row now counts, so its unknown scheme and branch are row errors
    assert [(e["row"], e["column"]) for e in body["errors"]] == [(8, "Scheme GROUP Name"), (8, "Branch Name")]
    assert body["summary"] == _summary(8, 4, 3, 0, 0, 0, 1, 0)
    assert body["notes"][0].startswith("4 rows are not counted as disbursements: CGST 2, FEES AND CHARGES - ADJUST 1,")


async def test_loan_period_stays_in_months_when_the_tenure_unit_is_years(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    s = (await client.get("/api/v1/irr/settings", headers=mis)).json()
    assert (await client.put("/api/v1/irr/settings", headers=mis, json={**s, "tenure_unit": "years"})).status_code == 200
    body = (await _upload(client, mis, HEADER + "L1,1,2026-11-05,Home Loan,B1,1000000,241,13.5,DISBURSEMENT TXN,A\n")).json()
    assert body["errors"] == [] and body["notes"] == []  # no "read in years"
    d = (await client.get("/api/v1/irr/detail?as_of=2026-11-05&period=TD", headers=mis)).json()
    assert d["items"][0]["tenure_months"] == 241.0  # not 241 x 12


async def test_reversal_in_the_same_file_excludes_its_disbursement(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    rows = ("R1,3,2026-11-05,Home Loan,B1,600000,180,14,Disbursement Reversal,A\n"  # before its disbursement
            "R1,1,2026-11-04,Home Loan,B1,600000,180,14,DISBURSEMENT TXN,A\n"
            "R1,2,2026-11-04,Home Loan,B1,5000,180,14,CGST,A\n"
            "R2,1,2026-11-05,Home Loan,B1,500000,60,12,DISBURSEMENT TXN,B\n")
    body = (await _upload(client, mis, HEADER + rows)).json()
    assert body["errors"] == []
    assert body["summary"] == _summary(4, 1, 2, 0, 1, 0, 0, 0)  # the reversal itself is not saved
    assert ("1 reversal row is not counted. Each excludes the disbursement with the same loan code and amount (1 in "
            "this file), so it no longer counts in the IRR.") in body["notes"]
    rep = (await client.get("/api/v1/irr/report?as_of=2026-11-05&level=company", headers=mis)).json()
    assert rep["total"]["periods"]["MTD"] == {"records": 1, "irr": 12.0, "amount": 500000.0}  # R2 only
    rec = (await client.get("/api/v1/irr/reconciliation?date_from=2026-11-01&date_to=2026-11-05", headers=mis)).json()
    assert (rec["total"]["rows"], rec["total"]["included"], rec["total"]["excluded"]) == (2, 1, 1)


async def test_reversal_in_a_later_upload_excludes_the_saved_disbursement(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    first = HEADER + ("S1,1,2026-11-03,Home Loan,B1,600000,180,14,DISBURSEMENT TXN,A\n"
                      "S2,1,2026-11-03,Home Loan,B1,500000,60,12,EFT DISBURSEMENT,B\n")
    assert (await _upload(client, mis, first)).json()["summary"]["new"] == 2
    later = HEADER + "S1,4,2026-11-05,Home Loan,B1,600000,180,14,CANCELLATION OF DISBURSEMENT,A\n"
    dry = (await _upload(client, mis, later, dry=True)).json()
    assert dry["errors"] == [] and dry["summary"]["excluded"] == 1
    rep = (await client.get("/api/v1/irr/report?as_of=2026-11-05&level=company", headers=mis)).json()
    assert rep["total"]["periods"]["MTD"]["records"] == 2  # a check changes nothing
    body = (await _upload(client, mis, later)).json()
    assert body["summary"] == _summary(1, 0, 0, 0, 1, 0, 0, 0)
    assert ("1 reversal row is not counted. Each excludes the disbursement with the same loan code and amount (1 "
            "uploaded before), so it no longer counts in the IRR.") in body["notes"]
    rep = (await client.get("/api/v1/irr/report?as_of=2026-11-05&level=company", headers=mis)).json()
    assert rep["total"]["periods"]["MTD"] == {"records": 1, "irr": 12.0, "amount": 500000.0}
    # uploading the disbursement again does not bring it back, and the reversal again changes nothing
    assert (await _upload(client, mis, first)).json()["summary"]["replaced"] == 2
    again = (await _upload(client, mis, later)).json()
    assert again["errors"] == [] and again["summary"]["excluded"] == 1
    rep = (await client.get("/api/v1/irr/report?as_of=2026-11-05&level=company", headers=mis)).json()
    assert rep["total"]["periods"]["MTD"]["records"] == 1
    rec = (await client.get("/api/v1/irr/reconciliation?date_from=2026-11-01&date_to=2026-11-05", headers=mis)).json()
    assert (rec["total"]["rows"], rec["total"]["excluded"]) == (2, 1)


async def test_a_reversal_without_its_disbursement_is_a_row_error(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    rows = ("U1,1,2026-11-05,Home Loan,B1,600000,180,14,DISBURSEMENT TXN,A\n"
            "U1,2,2026-11-05,Home Loan,B1,650000,180,14,DISBURSEMENT REVERSAL,A\n"  # another amount
            "U9,1,2026-11-05,Home Loan,B1,600000,180,14,DISBURSEMENT REVERSAL,Z\n")  # another loan
    body = (await _upload(client, mis, HEADER + rows, dry=True)).json()
    assert body["errors"] == [
        {"row": 3, "column": "LOAN CODE", "value": "U1", "message": (
            "Reversal (DISBURSEMENT REVERSAL): no disbursement of loan U1 with the amount 650000 was found, in this "
            "file or uploaded before. Check the loan code and the amount")},
        {"row": 4, "column": "LOAN CODE", "value": "U9", "message": (
            "Reversal (DISBURSEMENT REVERSAL): no disbursement of loan U9 with the amount 600000 was found, in this "
            "file or uploaded before. Check the loan code and the amount")}]
    assert body["summary"] == _summary(3, 0, 1, 0, 0, 0, 2, 0)


async def test_an_empty_txn_desc_is_a_row_error(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    body = (await _upload(client, mis, HEADER + "E1,1,2026-11-05,Home Loan,B1,600000,180,14,,A\n", dry=True)).json()
    assert body["errors"] == [{"row": 2, "column": "Txn DESC", "value": "", "message": (
        "Empty. The transaction type is needed to know whether the row is a disbursement")}]
    assert body["summary"] == _summary(1, 0, 0, 0, 0, 0, 1, 0)


async def test_sr_no_written_as_2_0_is_stored_as_2(client):
    t = await make_company()
    mis = await as_(client, t, "mis")
    wb = Workbook()
    ws = wb.active
    ws.append(REGISTER_HEADINGS)
    ws.append(["1000200030004009", 2.0, "2026-11-05", "Home Loan", "B1", 1500000.0, 180.0, 13.5, "DISBURSEMENT TXN", "A"])
    buf = io.BytesIO()
    wb.save(buf)
    r = await client.post("/api/v1/irr/disbursements", headers=mis,
                          files={"file": ("reg.xlsx", buf.getvalue(), "application/octet-stream")})
    assert r.status_code == 200 and r.json()["summary"]["new"] == 1, r.text
    d = (await client.get("/api/v1/irr/detail?as_of=2026-11-05&period=TD", headers=mis)).json()
    assert [(i["loan_account"], i["disbursement_ref"]) for i in d["items"]] == [("1000200030004009", "2")]
    # the same row from a CSV that wrote "2.0" is the same disbursement
    again = await _upload(client, mis, HEADER + "1000200030004009,2.0,2026-11-05,Home Loan,B1,1500000,180,13.5,"
                                                "DISBURSEMENT TXN,A\n")
    assert (again.json()["summary"]["new"], again.json()["summary"]["replaced"]) == (0, 1)


async def test_report_one_period_or_a_date_range(client, loaded):
    """BRD 3.1, the selection screen: the reporting period can be one of TD, MTD and YTD, or a date range."""
    t = loaded
    h = await as_(client, t, "mis")
    full = (await client.get(f"/api/v1/irr/report?as_of={DAY}&level=company", headers=h)).json()
    mtd = (await client.get(f"/api/v1/irr/report?as_of={DAY}&level=company&periods=MTD", headers=h)).json()
    assert list(mtd["periods"]) == ["MTD"] and list(mtd["total"]["periods"]) == ["MTD"]
    assert mtd["total"]["periods"]["MTD"] == full["total"]["periods"]["MTD"]
    two = (await client.get(f"/api/v1/irr/report?as_of={DAY}&level=company&periods=ytd,TD", headers=h)).json()
    assert list(two["periods"]) == ["TD", "YTD"]  # always in TD, MTD, YTD order
    assert (await client.get("/api/v1/irr/report?periods=QTD", headers=h)).status_code == 422

    # a date range: HLA's second tranche (15 Oct, 10 lakh, 240 months, 9%) and HLC (2 Nov, 10 lakh, 120 months, 10%)
    q = "date_from=2026-10-15&date_to=2026-11-02"
    rng = (await client.get(f"/api/v1/irr/report?{q}&level=company", headers=h)).json()
    assert list(rng["periods"]) == ["RANGE"] and rng["periods"]["RANGE"]["label"] == "15-10-2026 to 02-11-2026"
    # (21,600 + 12,000 lakh-months) / (20 lakh x 180 months) = 9.33%
    assert rng["total"]["periods"]["RANGE"] == {"records": 2, "irr": 9.33, "amount": 2000000.0}
    by_branch = {r["label"]: r["periods"]["RANGE"]["records"] for r in
                 (await client.get(f"/api/v1/irr/report?{q}&level=branch", headers=h)).json()["rows"]}
    assert by_branch == {"Branch One": 1, "Branch Two": 0, "Branch Three": 1}
    # a range may cross financial years: HLD of 31 Mar 2026 is in March's range
    march = (await client.get("/api/v1/irr/report?date_from=2026-03-01&date_to=2026-03-31&level=company", headers=h)).json()
    assert march["total"]["periods"]["RANGE"]["irr"] == 8.5
    d = (await client.get(f"/api/v1/irr/detail?{q}&product=HL", headers=h)).json()
    assert d["period"] == "RANGE" and d["totals"]["records"] == 2 and d["totals"]["irr"] == 9.33
    x = await client.get(f"/api/v1/irr/report?{q}&level=company&format=csv", headers=h)
    assert "15-10-2026 to 02-11-2026: Weighted average IRR (%)" in x.content.decode("utf-8-sig").splitlines()[0]
    assert (await client.get("/api/v1/irr/report?date_from=2026-11-02", headers=h)).status_code == 422
    assert (await client.get("/api/v1/irr/report?date_from=2026-11-02&date_to=2026-11-01", headers=h)).status_code == 422
