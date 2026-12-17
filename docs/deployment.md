# Deployment

Production topology (`docker-compose.prod.yml`): **Caddy** (automatic HTTPS, serves the admin web, proxies `/api`)
-> **backend** (FastAPI, one process) -> **PostgreSQL**. Only Caddy publishes ports (80/443). Photos live on a Docker
volume (local-disk storage; S3 is a later swap, see architecture.md).

## 1. Prerequisites
- A Linux host with Docker + Compose, a DNS name pointing at it, ports 80 and 443 open.
- Secrets: `openssl rand -hex 32` for `FILE_URL_SECRET`, a strong `POSTGRES_PASSWORD`, and the token signing key
  `JWT_PRIVATE_KEY` (ES256, one line):
  ```bash
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 | base64 | tr -d '\n'
  ```
  (or `python -m app.security.jwt_keys` from `backend/`). Only the server holds this key; tokens are checked with its
  public half, which cannot make tokens. The backend **refuses to start** with `APP_ENV=production` if
  `FILE_URL_SECRET` is default or shorter than 32 characters or `JWT_PRIVATE_KEY` is missing or not a P-256 key, and
  the compose file refuses to start if any required value is missing.

## 2. Configure and start
```bash
cp .env.production.example .env.prod      # fill in SITE_ADDRESS, PUBLIC_ORIGIN and the three secrets (never commit it)
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```
`alembic upgrade head` runs automatically when the backend starts. Caddy obtains the Let's Encrypt certificate for
`SITE_ADDRESS` on first request. The stack uses its own compose project name (`fieldsync-prod`), so it never shares
volumes with the development stack.

## 3. Create the first company and administrator (no demo data)
```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec -e BOOTSTRAP_ADMIN_PASSWORD='<12+ chars>' backend \
  python -m app.bootstrap --company-name "AHAM Housing Finance" --company-code aham \
  --admin-name "Jane Admin" --admin-email jane@ahamhfc.com --with-org
```
Creates the system admin (HR & Admin portal) and, with `--with-org`, the 7 regions and their branches from
`database/seed/aham_org.json` with **placeholder branch codes** (edit them in HR & Admin > Organization). It refuses to
run if the company code or email exists. Do **not** run `python -m app.seed` in production (it creates demo users).
Then sign in at `https://<SITE_ADDRESS>/admin/login`, upload the roster (Uploads; tick *temporary passwords*), set the
Settings, and give each person their temporary password privately.

## 3b. Place names for locations
The admin web shows a place name (for example "VRC Road, Vaddipalem, Nellore, Andhra Pradesh") beside every photo and
entry location, plus an "Open in Google Maps" link. Names are looked up by the **server** in the background after an
entry is accepted (never during Submit), stored once, and never replace the coordinates.
- `GEOCODER=nominatim` (default): free OpenStreetMap lookups. **Light use only**: at most 1 request/second (enforced),
  results cached, and OpenStreetMap's usage policy requires `GEOCODER_USER_AGENT` to contain a real contact email
  (production refuses to start without one). Not suitable for heavy production traffic.
- `GEOCODER=google` with `GOOGLE_MAPS_API_KEY`: Google Geocoding API (needs a Google Cloud project with billing), the
  better choice for exact addresses in India. Setup steps: google-maps-setup.md. The code path is unit-tested against
  sample responses only; it has not been run against Google with a real key.
- `GEOCODER=none`: no place names (the admin page then shows coordinates only).
Privacy: the coordinates of Sales Officers' photos and entries are sent to the chosen provider (OpenStreetMap or Google).
Mention this in your privacy notice. After 3 failed lookups a location stays without a name (coordinates unaffected).

## 3c. Km from the branch office to the meeting point
Every entry with GPS shows how far the meeting point (the GPS at Submit) is from the SO's branch office: on the web entry
page, in the Entries export ("Km from branch", "Km measured"), in the field map pop-up and table, and on the phone's
entry page. A background worker (`app/workers/distance.py`) works it out after the entry is accepted.
- First enter each branch office's location: HR & Admin > Organization > edit the branch > "Branch office location"
  (type `13.0827, 80.2707` or paste a Google Maps link; "Check in Google Maps" shows the pin). The table's "Location set"
  column shows which branches still need one. Saving a new location works out that branch's entries again.
- `DISTANCE_PROVIDER=straight` (default): the straight line on the map (free, no request).
- `DISTANCE_PROVIDER=google`: the driving distance Google suggests (Routes API `computeRoutes`, driving, no traffic,
  field mask `routes.distanceMeters`, billed as Compute Routes Essentials: one request per entry, plus one per entry of a
  branch whose location changes). Needs the **Routes API** enabled on the `GOOGLE_MAPS_API_KEY` project and in the key's
  API restrictions (google-maps-setup.md). If Google finds no route, or fails 3 times, the entry keeps the straight line
  and says so ("in a straight line"). It is the route Google suggests, not the path the SO actually travelled.
- `DISTANCE_PROVIDER=none`: off.
- Entries made before the branch locations were entered: `docker compose exec backend python -m app.backfill_distance`
  (add `--all` to work out every entry again, for example after switching from straight to google).
Privacy: with google, the branch office and meeting-point coordinates are sent to Google.

## 4. Mobile app
Build with the production API address baked in: `EXPO_PUBLIC_API_BASE_URL=https://<SITE_ADDRESS>` when building
(steps in mobile-setup.md). Before a production release, remove `usesCleartextTraffic` from `mobile/app.json` (it is
there only so development builds can reach a PC over plain HTTP) and sign with a real upload key.

## 5. Operations
- **Backups:** `infrastructure/deployment/backup.sh [dir]` (database dump, then photo archive). Restore: backup-restore.md.
- **Update:** `git pull` (or copy the new release), then rerun the `up -d --build` command. Migrations run on start.
- **Daily selection run:** set *Automatic daily run at* in Settings (e.g. 07:00) or have the master owner press *Run*
  each morning after setting the caller of the day. The daily job also closes actions whose window has passed.
- **Health:** `/health`, `/ready` (also proxied). JSON request logs on stdout with `correlation_id` and `duration_ms`;
  alert on `/ready` failures, 5xx rate, and a growing count of `transactional_outbox` rows with `processed_at IS NULL`.
- **One backend replica only** (in-process SSE hub and login limiter; see architecture.md).

## What was verified (local run of this exact stack, 2026-10-16, HTTP-only on localhost)
Build and start of all three images; bootstrap command (and its refusal on a second run); SPA deep links; security
headers (HSTS, CSP, nosniff, frame deny); admin login and dashboard in a browser under the CSP with no console errors;
SSE streaming through Caddy (30/30 events); 2 MB request rejected (413); login rate limit holds even when the client
spoofs `X-Forwarded-For`; internal API 404 while unkeyed; backup script + restore with identical counts; compose
refuses to start without secrets.
**Not verified:** real Let's Encrypt issuance and HTTP/2-3 (needs a public DNS name), behaviour under real internet
latency, and restoring the photo archive onto a fresh volume (the archive was only listed).
