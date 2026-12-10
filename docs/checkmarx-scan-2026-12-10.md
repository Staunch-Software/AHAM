# Checkmarx Fusion SAST scan, 10 December 2026: all 94 findings explained

> **Status:** the real problems (findings 29, 30 and 59, and problems A and B at the end) were fixed on 10 December 2026;
> see `docs/security.md`. The **Tighten** items below are not done yet.

The scan covered `AHAM-main.zip`: 286 files, 46,558 lines. It reported 15 Critical, 33 High, 37 Medium and 9 Low
findings. Every finding was checked against the code, and each verdict below cites the line that decides it.

## How to read a finding

The scanner follows a value from a **source** (where it enters) to a **sink** (where it is used). If no safe step sits
between them, it reports a finding. It does not know which values come from attackers. It also cannot tell when a check
sits in another file, or when code is a developer-only tool. That is why most findings are false alarms.

**Verdicts:**
- **Real:** someone can misuse it today. Fix it.
- **Tighten:** not exploitable as reported, but a cheap improvement is worth making.
- **Resolved:** no longer in the code.
- **False alarm:** safe as written. The reason is given.

## Summary

| Severity | Total | Real | Tighten | Resolved | False alarm |
|---|---|---|---|---|---|
| Critical | 15 | 0 | 1 | 0 | 14 |
| High | 33 | 2 | 9 | 1 | 21 |
| Medium | 37 | 1 | 7 | 0 | 29 |
| Low | 9 | 0 | 2 | 0 | 7 |
| **All** | **94** | **3** | **19** | **1** | **71** |

The 3 real findings are two problems:
- the **document upload file type** (29, 30);
- the **Excel export size** (59).

Checking the findings also turned up **two real problems the scanner did not report** (A and B at the end).

---

## Critical (15)

| # | Where | Scanner says | What the code actually does | Verdict |
|---|---|---|---|---|
| 1 | `admin-web/.../map/googleMaps.ts:29-30` | Code injection through `window[cb]` | `cb` is the fixed text `'__fieldsyncMapsReady'`. No user value reaches it. The Maps key is URL-encoded. | False alarm |
| 2 | `backend/alembic/script.py.mako:1` | Code injection (`message`) | This is Alembic's template for **new migration files**. It runs only when a developer types `alembic revision` on their own machine. It is never used by the running server. | False alarm |
| 3 | `script.py.mako:12` | Code injection (`imports`) | Same template as #2. | False alarm |
| 4 | `script.py.mako:22` | Code injection (`upgrades`) | Same template as #2. | False alarm |
| 5 | `script.py.mako:26` | Code injection (`downgrades`) | Same template as #2. | False alarm |
| 6 | `alembic/versions/d4e6a9c2f1b7_...py:22→48` | Code injection (`REGION_LANGUAGE`) | The values are fixed constants in the migration, and they are passed to SQL as bound parameters. | False alarm |
| 7 | `backend/app/api/deps.py:114-117` | Improper authentication | `scope_guard` is an **extra** check that only adds a clearer 403. With a bad token it does nothing, and the endpoint's own sign-in check returns 401. Every route has a sign-in check except: login, refresh and logout, signed file links, and the SSE stream (which uses a ticket). Tokens are pinned to ES256. | False alarm |
| 8 | `api/v1/documents.py:93 → services/summarize.py:26` | Code injection: document text goes into the AI prompt | Summarising a document means sending its text to Gemini; that is the purpose of the feature. Nothing the AI returns is run as code: the summary is shown as plain escaped text. Summaries are **off** in production (`SUMMARIZE_DOCUMENTS` defaults to false). | False alarm |
| 9 | `documents.py:125 → summarize.py:26` | Code injection: `category` goes into the AI prompt | Same reasoning as #8 for the prompt. However, `category` is free text with no allowed list. A value longer than 50 characters fails *after* the file is stored, so the user gets a 500. | Tighten: allow only kyc / income / property / application / other |
| 10 | `backend/app/core/config.py:25` | Hard-coded credential `file_url_secret` | The value in the code is a dev placeholder. When `APP_ENV` is not development, the server refuses to start with it, or with any value under 32 characters (`config.py:63-71`). Production sets its own secret. | False alarm |
| 11 | `config.py:27 → services/ocr.py:51` | Command injection (`tesseract_cmd`) | The Tesseract path comes only from server settings, which a user cannot change. pytesseract runs it without a shell. | False alarm |
| 12 | `config.py:28 → ocr.py:27` | Command injection (`ocr_languages`) | Also from server settings only. No caller passes a user value. | False alarm |
| 13 | `backend/app/seed.py:27 → :89` | Hard-coded credentials (`DEMO_USERS`) | The list holds only demo employee codes, names and roles. It holds no passwords. The seed is a dev command: the production container never runs it, and the deployment guide says not to. | False alarm |
| 14 | `seed.py:84 → :95` | Hard-coded password | The password comes from the `SEED_PASSWORD` environment variable. If that is not set, a random one is generated (`secrets.token_urlsafe`). Nothing is written in the code. | False alarm (optional: make the seed refuse to run when `APP_ENV=production`) |
| 15 | `services/recordings/validate.py:121 → :43` | Unrestricted upload of a dangerous file type | This line only shortens text that Gemini returned to the field's length limit. No file is involved. Voice uploads are already restricted: an audio type allowlist, plus a check of the file's first bytes. | False alarm |

## High (33)

| # | Where | Scanner says | What the code actually does | Verdict |
|---|---|---|---|---|
| 16 | `admin-web/src/app/App.tsx:91 → callcentre/CallScreen.tsx:152` | Input validation: the `id` from the URL | The router turns `%2F` back into `/`, so a crafted link can make the page call another `/api/...` path with the user's own sign-in. Little is exposed: the response is shown as escaped text, and the server still checks each request. The same pattern is in EntryDetail and EntryDocumentDetail. | Tighten: encode the id, or accept only UUIDs |
| 17 | `branch/AnswerDialog.tsx:17-21` | Input validation (`note`) | The note is sent as JSON. The server limits it to 500 characters, and React escapes it on screen. | False alarm |
| 18 | `compliance/Compliance.tsx:103-105` | Input validation (date range) | The values come from date pickers and are sent as encoded parameters. The server types them as dates and caps the range at 62 days. | False alarm |
| 19 | `documents/EntryDocumentDetail.tsx:31 → :65` | Cross-site scripting through `href` | The link is always a server-built signed address, `/api/v1/files/{uuid}?…&sig=`. It can never be a `javascript:` link. | False alarm |
| 20 | `entries/EntryDetail.tsx:49 → :123` | Cross-site scripting through `p.url` | Same kind of signed server link. `rel="noreferrer noopener"` is present. | False alarm |
| 21 | `irr/DisbursementRegister.tsx:79 → services/exporting.ts:27` | Input validation (export file name) | `fileName()` replaces every unusual character with `_`. | False alarm |
| 22 | `DisbursementRegister.tsx:110 → irr/shared.tsx:42` | Input validation (file name from the date range) | Same `fileName()` cleaning as #21. | False alarm |
| 23 | `irr/IrrAnalyticsPage.tsx:62 → :373` | Improper authorisation (region picked in the browser) | The picker only filters what is shown. The server always limits IRR data to the user's own branches and adds the region filter on top (`irr.py:76-83`). A user who picks another region gets nothing extra. | False alarm |
| 24 | `irr/IrrSettings.tsx:79 → :33` | Input validation (product names) | Saving needs the `irr.manage` permission (MIS or admin). The server validates the body. React escapes the names. | False alarm |
| 25 | `IrrSettings.tsx:104 → :32` | Input validation (alias names) | Same as #24. | False alarm |
| 26 | `admin-web/src/services/api.ts:29-32` | Credentials not protected enough | True in part. The short-lived access token is kept in memory only, but the **30-day refresh token is in `localStorage`**, which any script on the page could read. CSP (`script-src 'self'`, no inline scripts) lowers the risk. Each refresh token works only once, but reusing an old one does not end the session. | Tighten: end the whole sign-in session when an old refresh token is reused; later, move the token to an HttpOnly cookie |
| 27 | `services/auth.tsx:77 → :80` | Missing authorisation (portal from the login response) | The portal value only decides which screens are shown. The server picks the portal from the user's role, puts it in the token, checks it on every request (`deps.py:47`), and each route checks its permission. | False alarm |
| 28 | `archive/mobile-flutter/android/.../debug/AndroidManifest.xml:8` | Cleartext (http) traffic allowed | That was the old Flutter app's **debug** build, and the folder has now been deleted. Note: the **current** Expo app also allows http (`mobile/app.json`, `usesCleartextTraffic: true`), which was needed for LAN testing. Production uses https, so turn it off for the production APK. | Resolved (see the note for the Expo app) |
| 29 | `api/v1/documents.py:136 → :206` | Input validation: the browser's file type is trusted | **Real.** The upload's Content-Type, chosen by the uploader, is stored as the document's type. The view link serves the file back with that type, `inline`, from the app's own domain. A sales officer or branch manager could upload an HTML page. Two attacks follow: a fake login page on finqestra.staunchtec.com, or, together with a second upload labelled as JavaScript, a script the CSP allows (`script-src 'self'`). Within the 5-minute link window, that script could read the refresh token (#26). | **Real:** detect the type from the file's bytes, accept only PDF / JPEG / PNG / WebP, serve anything else as a download, and add `Content-Security-Policy: sandbox` to document responses |
| 30 | `documents.py:156 → :236` | Same, for the raw upload route (mobile style) | Same problem: `request.headers["content-type"]` is stored as-is. | **Real:** same fix as #29 |
| 31 | `api/v1/exports.py:38 → :43` | Injection into the Excel file (header row) | Row values are made safe (a cell starting with `=` is stored as text), but the **header** row is not. The header comes from the requester's own request, and the web app only sends fixed column titles, so only the requester's own file could be affected. | Tighten: apply the same safety step to headers |
| 32 | `api/v1/reports.py:311 → :745` | Header injection (`Content-Disposition`) | The file name includes the caller's full name. Header injection is impossible, because the server refuses line breaks in headers. **But** a name with Tamil (or any non-Latin) letters, or with a `"`, makes the download fail with a 500. | Tighten (and a real bug): use a safe ASCII name, or the `filename*=UTF-8''…` form |
| 33 | `reports.py:766 → :1314` | Same, for the multi-caller report | Same as #32. | Tighten |
| 34 | `api/v1/uploads.py:155 → :157` | Deserialisation of untrusted data (photo opened with PIL) | PIL does not run code from images. It does accept every image format, though, and checks the type only afterwards. A small, highly compressed PNG can expand to about 0.5 GB in memory. The work also runs inside the request, which blocks other requests meanwhile. | Tighten: allow only JPEG/PNG/WebP, lower the pixel limit, process in a background thread |
| 35 | `core/config.py:11` | Credentials sent without encryption (`database_url`) | The default is a local development address. In production the database is reached only over Docker's internal network, and its port is not published. | False alarm |
| 36 | `backend/app/import_takeoff.py:591 → :643` | CSV (formula) injection | This is a command-line tool that an operator runs on the server. The API never uses it, and it writes the operator's own report file. | False alarm |
| 37 | `import_takeoff.py:690 → :639` | Path traversal | Same command-line tool. The file path is the operator's own argument. | False alarm |
| 38 | `backend/app/recordings_check.py:83 → :53` | Path traversal | Command-line check for the voice setup. `--samples` is a folder the operator chooses. | False alarm |
| 39 | `services/document_text.py:31 → summarize.py:26` | Injection of `category` into the AI prompt | Same as #9. | Tighten (same allowed list as #9) |
| 40 | `services/irr/export.py:544 → :546` | Formula injection (region name in Excel) | The region name is written to the cell without the existing `_safe()` step. Only admins can set region names, so the risk is low. | Tighten: wrap it in `_safe()` |
| 41 | `irr/export.py:571 → :572` | Formula injection (branch name) | The branch name is written as `"   " + name`. With leading spaces, Excel never treats it as a formula. | False alarm |
| 42 | `irr/export.py:652 → :653` | Formula injection (region name, second sheet) | Same as #40. | Tighten |
| 43 | `irr/export.py:677 → :678` | Formula injection (branch name, second sheet) | Same as #41. | False alarm |
| 44 | `services/recordings/extract.py:68 → :42` | Injection: the transcript goes into the AI prompt | Gemini's answer must follow a fixed schema and is then checked (`validate.py`). Only the allowed fields are kept, each value must be backed by words that really appear in the transcript, phone and length rules apply, and the result only fills the agent's own draft. | False alarm |
| 45 | `recordings/pipeline.py:90 → :94` | Path traversal (`suffix`) | The file extension is set by the server from its own list of allowed audio types, and the file sits in a fresh temporary folder. | False alarm |
| 46 | `pipeline.py:90 → recordings/forms.py:51` | Input validation (`form_version`) | It is checked against the known form versions when the upload starts (`recordings.py:113`). | False alarm |
| 47 | `services/sankalp/engine.py:321-322` | Input validation (`nxt`, the next date) | It is a validated `date` field, with a calendar check as well. | False alarm |
| 48 | `workers/outbox.py:67 → api/v1/events.py:44` | Injection into the live-update stream | The event type is always the fixed text `"entry.created"`, and the data is JSON-encoded (no raw line breaks). | False alarm |

## Medium (37)

| # | Where | Scanner says | What the code actually does | Verdict |
|---|---|---|---|---|
| 49 | `documents/DocumentGallery.tsx:64 → :160` | Open redirect (`d.url`) | The link is a server-signed relative address (`/api/v1/documents/{uuid}/view?…`), so it cannot send anyone to another site. The **file** behind it is the real problem: see #29. | False alarm (see #29) |
| 50 | `services/auth.tsx:75 → api.ts:32` | Password kept in web storage | The password is only sent in the login request. Only the tokens from the response are stored. | False alarm |
| 51 | `auth.tsx:101 → api.ts:32` | New password kept in web storage | Same as #50, for the change-password screen. | False alarm |
| 52 | `admin-web/src/utils/pdf.ts:62 → :71` | Numeric error | A damaged JPEG that reports a width or height of 0 makes the scale infinite, and the PDF comes out broken. Only the user's own scan is affected. | Tighten: reject images with zero size |
| 53 | `api/v1/branch.py:93 → :33` | Loop size taken from input (`page`) | Page size is capped at 500, and the query uses LIMIT. A huge page number just returns an empty page. | False alarm |
| 54 | `api/v1/calling.py:525 → :509` | Loop size taken from input | It loops over the caller's own company rows, and only master owners can call it. | False alarm |
| 55 | `calling.py:579 → :469` | Loop size taken from input | The languages list is limited to 20 items. | False alarm |
| 56 | `calling.py:755 → services/sankalp/handoff.py:205` | Object access violation (`setattr` from the request) | The request model rejects unknown fields and contains no ids or company fields. The entry is scoped to the company, and the caller is checked to belong to it. | False alarm |
| 57 | `documents.py:148 → :80` | Loop size taken from input (`file_name`) | The loop is harmless, but `file_name`, `category` and `sub_type` have no length limit while the database columns do. A long value gives a 500. Also, the database engine logs the row's values when an insert fails, and those can include OCR text from KYC documents. | Tighten: add length limits, and set `hide_parameters=True` on the database engine |
| 58 | `api/v1/entry_documents.py:40 → :42` | Error output not cleaned | The error repeats only the caller's own date text inside a fixed message. No internal details are shown. | False alarm |
| 59 | `api/v1/exports.py:24 → :39` | Loop size taken from input (rows) | **Real.** Any signed-in user can call `/exports/xlsx`. Rows are capped at 100,000, but cells per row are not, and the body can be up to 16 MB. The workbook is built on the server's single worker, so one big request makes everyone else wait. | **Real:** cap cells per row (80) and rows sensibly, and build the file in a background thread |
| 60 | `api/v1/imports.py:245 → :263` | Privacy: passwords in the response | By design: when a roster import creates accounts, their temporary passwords are shown once, only to the person importing, and never stored. **But** this code has a real problem the scanner missed: see A at the end. | False alarm (see A) |
| 61 | `imports.py:271 → :280` | Loop size taken from input | It loads the Emp IDs of the importer's own company once. | False alarm |
| 62 | `api/v1/irr.py:512 → :511` | Privacy (`loan_account`) | IRR routes need `irr.view` (branch manager and above, MIS, admin). Rows are limited to the user's company and visible branches. Loan accounts are never written to the logs. | False alarm |
| 63 | `irr.py:533 → :604` | Privacy (`loan_account` → region_id) | These are totals per region and do not include loan accounts. The access rule is the same as #62. | False alarm |
| 64 | `irr.py:533 → :600` | Privacy (`loan_account` → branch_id) | Same as #63. | False alarm |
| 65 | `irr.py:533 → :602` | Privacy (`loan_account` → region_id) | Same as #63. | False alarm |
| 66 | `irr.py:683 → :697` | Privacy (`loan_account`) | Same access rule as #62. | False alarm |
| 67 | `irr.py:685 → :697` | Privacy (`loan_account`) | Same as #66. | False alarm |
| 68 | `irr.py:801 → :839` | Privacy (`loan_account`) | Same access rule as #62. A change is recorded only in the audit table, which needs `audit.read`. | False alarm |
| 69 | `irr.py:903 → services/irr/settings.py:89` | Loop size taken from input (IRR settings) | Only MIS and admin can save it, but the product and alias lists have no size limit, and each product is saved with its own UPDATE. | Tighten: cap the lists (about 500) |
| 70 | `irr.py:903 → :911` | Same | Same as #69. | Tighten (same fix) |
| 71 | `irr.py:903 → :910` | Same | Same as #69. | Tighten (same fix) |
| 72 | `api/v1/org.py:74 → :80` | Object access violation (`setattr`) | Only admins can call it. The update model has no id, company or password fields, and references are re-checked. | False alarm |
| 73 | `org.py:74 → :79` | Loop size taken from input | It loops over the fixed fields of the update model. | False alarm |
| 74 | `org.py:116 → :119` | Loop size taken from input | Same as #73. | False alarm |
| 75 | `org.py:149 → :158` | Object access violation | Same as #72. | False alarm |
| 76 | `org.py:150 → :158` | Object access violation | Same as #72. | False alarm |
| 77 | `org.py:203 → :212` | Object access violation | Same as #72. | False alarm |
| 78 | `org.py:329 → :343` | Object access violation | Same as #72. | False alarm (optional: length limits on the company contact and address fields) |
| 79 | `org.py:330 → :343` | Object access violation | Same as #72. | False alarm |
| 80 | `core/config.py:14 → :72` | Weak encryption (`jwt_private_key`) | ES256 on curve P-256 is a strong, current choice. The algorithm is pinned. Outside development, the server refuses a missing key or a key on any other curve. | False alarm |
| 81 | `services/irr/register.py:78 → :79` | Loop size taken from input | It stops at the first row that is not empty, to find the header. | False alarm |
| 82 | `recordings/validate.py:87 → :122` | Sensitive data in a response (transcript excerpt) | The excerpt is at most 500 characters of the transcript, and it goes only to the sales officer who made the recording, who already sees the full transcript. | False alarm |
| 83 | `services/tabular.py:44 → :47` | Loop size taken from input (uploaded spreadsheet) | The whole file is read into memory *before* the row limit is checked, and the reading blocks other requests. Only privileged roles can upload. | Tighten: stop reading at the row limit, and read in a background thread |
| 84 | `workers/geocode.py:43 → :45` | Sensitive data in the log | Keys are already removed from logs (`RedactSecrets`), but the error text includes the request URL, which carries the customer's latitude and longitude. | Tighten: log only the error type and status code |
| 85 | `workers/outbox.py:70 → :75` | Sensitive data in the log | It logs no event data. The log is JSON and its secrets are filtered. | False alarm |

## Low (9)

| # | Where | Scanner says | What the code actually does | Verdict |
|---|---|---|---|---|
| 86 | `callcentre/CallerAnalyticsModal.tsx:815` | `target="_blank"` without `rel` | It is a same-site link, and browsers add `noopener` anyway. **Separate bug:** the link `/entries/{id}` has no portal prefix, so it opens a Not found page. The same bug is in `MasterTeamAnalyticsModal.tsx:958` and `TeamAnalyticsPage.tsx:1026`. | False alarm (the broken link should be fixed) |
| 87 | `api/v1/auth.py:150 → :38` | Trust boundary in session (`claims`) | Here "session" means the database session, not a web session. The claims come from a verified ES256 token, and the user is re-checked on every request (status, portal, sign-in still valid). | False alarm |
| 88 | `auth.py:151 → :38` | Trust boundary in session (`user`) | Same as #87. | False alarm |
| 89 | `documents.py:145 → :115` | Trust boundary in session (`category`) | Database session again. Category is just a saved value; see #9 for the length issue. | False alarm |
| 90 | `documents.py:148 → :115` | Trust boundary in session (`file_name`) | Same as #89. The file name is cleaned to letters, digits and `. - _ space`. | False alarm |
| 91 | `backend/app/main.py:91 → :96` | Log forging (headers) | The app accepts the `X-Correlation-ID` header as sent and repeats it in logs and responses. Logs are JSON, so line breaks cannot forge entries, but the value should still be checked. | Tighten: accept only `[A-Za-z0-9_-]{1,64}`, else make a new one |
| 92 | `main.py:91 → :104` | Log forging (headers) | Same as #91. | Tighten (same fix) |
| 93 | `main.py:96` | Log forging (URL) | The app's own log line holds only the path, not the query string or headers, in JSON. | False alarm (but see the note below) |
| 94 | `main.py:109 → :104` | Log forging (URL) | Same as #93. | False alarm |

**Note on #93 and #94:** uvicorn's own access log (not the app's) records full URLs. That includes signed-link `sig=` values, SSE `ticket=` values and customer searches (`q=`). Turn it off or filter it in production.

---

## Real problems the scanner did not report

**A. HR can make itself System admin through the roster import (High).**
- **Where:** `backend/app/api/v1/imports.py:168-236`.
- **Who:** the Sankalp monitor (HR) role. It has `reference.import` but **not** `users.manage`.
- **How:** the Role column accepts every role, "System admin" included, and the change also applies to existing
  accounts.
- **Effect:** HR can upload a row with its own Emp ID and the System admin role, and becomes admin at once. It could
  also create a new admin and receive that account's password, demote real admins, or lock them out with an exit date.
- **Fix:** unless the importer has `users.manage`, accept only field and call-centre roles, and leave HR and admin
  accounts unchanged.

**B. One PDF can crash the backend (Medium).**
- **Where:** `backend/app/services/ocr.py:22`.
- **Who:** a sales officer or branch manager.
- **How:** OCR renders every page of an uploaded PDF at 300 DPI, all in memory and inside the request, with no page
  limit. One 15 MB PDF with thousands of blank pages can use up the server's memory, and the backend restarts.
- **Fix:** cap the number of pages and their pixel size, and run OCR in a background thread or job.

## Order to fix

1. A (HR becomes admin) and #29/#30 (document file type), together with #26 (end the session when an old refresh token is reused).
2. B (OCR) and #59 (Excel export size).
3. The **Tighten** items. #32/#33 are also a real bug: report downloads fail for non-Latin caller names.
4. The broken "open entry" links (#86) and `usesCleartextTraffic` for the production APK (#28 note).
