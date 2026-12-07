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
| 06 | JWT uses HS256 (Low) | **Kept, with `jti` added.** One service both signs and verifies, so an asymmetric key adds no protection here. Non-development environments refuse to start with a secret shorter than 32 characters (256 bits). Sign-out revocation is handled as in 01. |
| 07 | `Via: 1.1 Caddy` header (Low) | **Fixed** in `infrastructure/deployment/Caddyfile` (`-Via`). `/ready` (the database check) is no longer exposed through the proxy. |
| 08 | CSP `style-src 'unsafe-inline'` (Low) | **Not changed yet, needs a test.** The app's own pages need no inline styles (React sets styles through the DOM, and Vite builds CSS into files). Google Maps on the Field map page injects style elements. Google's CSP guide allows a per-request nonce instead of `'unsafe-inline'`. That means serving `index.html` through Caddy `templates` with a nonce that also appears in the header. It must be tested with Caddy and a real Maps key before it goes live. The risk is low meanwhile: `script-src` has no `'unsafe-inline'`, so injected CSS cannot run code. |
| 09 | `/health` public (Info) | **Kept on purpose.** The Sales Officer app calls `/health` to know whether it is online. It returns only `{"status":"ok"}`. |
| — | No `Cache-Control` on API responses | **Fixed.** Every `/api/` response is `Cache-Control: no-store`, unless the endpoint sets its own. |

**To deploy:** rebuild the backend (it runs the migration on start), reload Caddy with the new Caddyfile, and install
APK 1.5.0 (it reads `/settings/public`). Nobody has to sign in again: an access token from before the change is refused
once, and the web and phone apps renew it with their refresh token and repeat the request.
