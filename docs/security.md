# Security notes

**Implemented and tested:** argon2id password hashing (off the event loop); short-lived access JWT + rotating
single-use refresh tokens (only the hash is stored); deactivation takes effect immediately; role checks on every
endpoint; company isolation on every query (cross-tenant records return 404); role permissions and branch / cluster / region scope (docs/roles-and-portals.md); Sales Officer record ownership; signed
5-minute photo URLs (no public files, path-traversal-safe storage keys); checksum/type/size validation on uploads;
thumbnails re-encoded without EXIF; login-failure rate limit (5 per 15 min per IP+email, in-process); request body size
limits; SSE tickets (60 s, single purpose, company-scoped, refused as access tokens); one login portal per role;
temporary passwords that must be replaced at first sign-in; refusal to start non-development environments with weak secrets; audit log for admin changes.

**Dependency checks** (run in CI): `pip-audit`, `npm audit --omit=dev`. At the last run the findings were fixed by
upgrading FastAPI/Starlette, Pillow, PyJWT, python-multipart, pytest, axios and React Router; web production
dependencies report 0 vulnerabilities. `pip-audit` on the pinned `requirements.txt` reports no known vulnerabilities (re-run after the upgrade).

**Third-party disclosure:** with `GEOCODER=nominatim|google` the coordinates of Sales Officers' photos and entries are sent
to OpenStreetMap / Google for place names; set `GEOCODER=none` to disable.

**Not done / needs a decision:** encryption at rest for mobile SQLite and photos; refresh-token reuse detection (a
replayed rotated token is rejected but does not revoke the whole family); shared rate limiter for multi-instance;
retention policy for photos and location data; self-service password reset (HR issues a temporary password); MFA for admins; login limiter keys on the
connecting IP, so behind a proxy configure trusted forwarded headers.

## Security assessment, December 2026: what was done

The assessment of `finqestra.staunchtec.com` (5 Dec 2026, OWASP / PTES) reported 9 findings. Each is pinned by a test
in `backend/tests/test_security_report.py`.

| # | Finding | Response |
|---|---|---|
| 01 | Token not invalidated on logout (High) | **Fixed.** Each access token now carries its sign-in session (`sid`) and its own id (`jti`). Every request checks that the session is still open, so sign-out ends the access token at once instead of when it expires (15 min). `POST /auth/logout` accepts the bearer token, the refresh token, or both, and always answers 204. The 422 in the report came from calling it without the refresh token. A password change ends all other sessions. Refresh rotation keeps the same session. No Redis is needed: the session lives in `refresh_tokens.session_id` (migration `a7c3e9f1d2b4`). Tokens issued before the change are refused once; both apps renew them silently. |
| 02 | Cross-scope access via query parameters (Medium) | **Fixed.** No other region's data was returned: every query already intersected the filter with the user's scope, and the report's 46- and 78-byte answers were empty lists. Now every API request with a `branch_id`, `region_id` or `cluster_id` outside the user's scope is refused with **403 `out_of_scope`** (one check, `scope_guard`, for all routers). Company-wide roles and callers (whose lists come from allocations) are not affected. The `/regions` and `/clusters` pick-lists now show only the user's scope, so no screen offers a region they may not open. |
| 03 | Settings readable by all roles (Medium) | **Fixed.** `GET /settings` needs `settings.manage` (admin). The apps read `GET /settings/public`, which returns only the voice-recording policy and its consent notice. |
| 04 | Employee roster visible to the call-centre lead (Medium) | **Fixed.** The call-centre lead sees only callers and call-centre leads. Managers see their branches' people. Admin and HR see the whole roster. E-mail and the temporary-password flag are returned only to admins, and only admins can search by e-mail. |
| 05 | All branches visible to callers (Low) | **Fixed.** A caller gets only the branches of the entries on their own list. Others get their scope. |
| 06 | JWT uses HS256 (Low) | **Fixed in scan 3 (V-01): ES256**, see below. Before that it was kept with `jti` added. |
| 07 | `Via: 1.1 Caddy` header (Low) | **Fixed** in `infrastructure/deployment/Caddyfile` (`-Via`). `/ready` (the database check) is no longer exposed through the proxy. |
| 08 | CSP `style-src 'unsafe-inline'` (Low) | **Fixed in scan 3 (V-02): per-request nonce**, see below. |
| 09 | `/health` public (Info) | **Kept on purpose.** The Sales Officer app calls `/health` to know whether it is online. It returns only `{"status":"ok"}`. |
| — | No `Cache-Control` on API responses | **Fixed.** Every `/api/` response is `Cache-Control: no-store`, unless the endpoint sets its own. |

**To deploy:** rebuild the backend (it runs the migration on start), reload Caddy with the new Caddyfile, and install
APK 1.5.0 (it reads `/settings/public`). Nobody has to sign in again: an access token from before the change is refused
once, and the web and phone apps renew it with their refresh token and repeat the request.

## Security assessment scan 3, 10 December 2026: what was done

Scan 3 (Burp Suite, after the voice, document and call-centre features) found 1 Medium, 2 Low and 2 Info. The three
Medium and Low findings are fixed and pinned by `backend/tests/test_security_scan3.py` and
`admin-web/tests/cspNonce.test.ts`.

| # | Finding | Response |
|---|---|---|
| V-01 | HS256 JWT signing (Medium) | **Fixed: ES256** (ECDSA P-256), `backend/app/security/jwt_keys.py`. Access tokens and live-update tickets are signed with a private key that only the server holds, read from `JWT_PRIVATE_KEY` (base64 of the PEM, one line; how to make it: `docs/deployment.md`). Tokens are verified with its public half, which cannot make tokens. Only ES256 is accepted, so HS256, `alg: none` and tokens signed with any other key get 401. Production refuses to start without a P-256 key. Development makes a temporary key at each start. `JWT_SECRET` is no longer used. Refresh tokens are random values whose hash is stored, not signed tokens, so on deploy nobody signs in again: the old access token is refused once and the apps renew it. |
| V-02 | CSP `style-src 'unsafe-inline'` (Low) | **Fixed: `style-src 'self' 'nonce-…'`**. The app's own styles are CSS files, and React sets styles through the DOM, which CSP allows. Caddy makes a random value per request (`{http.request.uuid}`) and puts it in the header and, through `templates`, in a `csp-nonce` meta tag in `index.html`, which is served `Cache-Control: no-store`. Google Maps (Field map page) copies the nonce from a nonce-carrying `<style>` and `<script>` that the map loader adds. Checked in a browser behind the production Caddyfile: a `<style>` without the nonce and a `style="…"` attribute are blocked; the app's page shows no violations; Google Maps (with a made-up key) loaded its 3 style blocks with no violation. Without the nonce on a `<style>`, all 3 were blocked. Not yet seen with a real Maps key. |
| V-03 | 422 reply echoed the raw request (Low) | **Fixed.** FastAPI's default validation reply includes the value that was sent (`input`, `ctx`), so a body that is not JSON came back whole, including any token pasted into it. The API now answers 422 with only `type`, `loc` and `msg` for each field (`app/main.py`). |
| V-04 | Camera allowed for the site (Info) | **Kept on purpose.** `camera=(self)` lets the admin web's document scanner use the camera on this site only. The microphone stays blocked: voice recording happens in the phone app, not the browser. |
| V-05 | Login error mentions e-mail (Info) | **Kept.** Staff sign in with Emp ID or e-mail, and the sign-in screen says so, so the message reveals nothing new. Sign-in is rate-limited. |

**To deploy scan 3:** add `JWT_PRIVATE_KEY` to `.env.prod` first (the stack will not start without it), then rebuild
both images (`up -d --build`: the backend for V-01/V-03, the web image for the Caddyfile and `index.html`). No new APK
is needed and nobody has to sign in again.

## Checkmarx Fusion SAST scan, 10 December 2026: what was done

The source scan reported 94 findings (15 Critical, 33 High, 37 Medium, 9 Low). Each was checked against the code. Three
are real, and checking them found two more problems the scanner did not report. Those five are fixed and pinned by
`backend/tests/test_security_scan4.py` and `test_reference_imports.py`. The rest are false alarms (for example the
Alembic template, operator command-line tools, and values that come from server settings) or small hardening items.
The full list, with the reason for each verdict, is in `docs/checkmarx-scan-2026-12-10.md`.

| # | Problem | Response |
|---|---|---|
| 29, 30 | Uploaded documents were served back as the type the uploader claimed (High) | **Fixed.** The type is read from the file's first bytes (`app/services/file_types.py`). Accepted: PDF, JPEG, PNG, WebP, GIF, BMP, TIFF, HEIC, Word and Excel. Anything else, including HTML, SVG and scripts, gets 415 with a plain message. The stored type and file extension are the detected ones. The view link shows only PDFs and photos in the browser (photos with `Content-Security-Policy: sandbox`); everything else, including documents stored before this fix, is sent as a download (`application/octet-stream`, `attachment`). File names in any script now work (`filename*=UTF-8''…`). |
| 59 | Any signed-in user could tie up the server with one large Excel export (Medium) | **Fixed.** At most 80 columns, 100,000 rows, 2,000,000 cells, and 32,767 characters a cell (Excel's own limit). The workbook is built in a background thread, two at a time. Header cells are now kept as text too, like the rows. |
| A | HR could make itself System admin through the roster import (not reported by the scanner) | **Fixed.** Only someone with `users.manage` (the System admin) may give an HR & Admin portal role (HR, MIS, System admin) through the roster, or change such an account in any way. For anyone else those rows are refused with a reason, and the rest of the file is imported. A matching email in another company no longer shows that company's Emp ID. |
| B | One PDF could fill the server's memory during OCR (not reported by the scanner) | **Fixed.** OCR reads at most 15 pages, one page at a time, each drawn at no more than 18 megapixels (A4 keeps the full 300 DPI). A photo larger than that is skipped from its header, before it is decoded. OCR runs in a background thread, two documents at a time. |

**To deploy:** rebuild the backend (`up -d --build`). No database change, no new environment value and no new APK are needed.
