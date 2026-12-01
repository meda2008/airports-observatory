# Independent public deployment — awaiting target server

Current public frontend remains https://public.example.invalid (configurable via `FRONTEND_ORIGIN` / `PUBLIC_WEB_HOSTS`).
The live candidate has NOT been enabled against an unverified public API.

## Target and isolation

Obtain the intended Linux SSH host/alias and username before any migration.
Inspect current Docker networks/volumes, disk capacity, 80/443 listeners and
existing reverse proxy. Do not replace its global configuration or existing
services. Use a dedicated Compose project (`-p PROJECT`) and unused localhost
port, e.g. 18081. Compose scopes the data and collector-state volumes to that
project; confirm both target names before moving any files.

Candidate hostnames (configure via environment variables):

- `PUBLIC_WEB_HOSTS` (e.g. `public.example.invalid`): same-origin public frontend and read-only `/api/*` routes; denies `/console*`, `/api/admin/*`, and `/internal/*`.
- `PUBLIC_API_HOST` (e.g. `api.example.invalid`): public read-only routes; CORS only for `FRONTEND_ORIGIN`.
- `ADMIN_HOST` (e.g. `admin.example.invalid`): authenticated console and management API.

Use compose.three-services.yaml plus compose.public-gateway.yaml. Do not combine
the legacy compose.production.yaml, which creates another global 80/443 proxy.
Route the two new hostnames through the selected server's existing TLS reverse
proxy to the dedicated localhost web port, preserving Host. Do not disable TLS,
expose /internal, publish the SQLite volume or place credentials in the image.
The public API host strips client Authorization and blocks management routes.
The management host serves a login shell. API routes require the HttpOnly,
SameSite=Strict session Cookie or a valid Bearer token. Legacy Basic username
`admin` is still accepted on the management host, but Basic writes require the
exact HTTPS `Origin`. Browser session writes must be same-origin; cross-site
requests are rejected even when a credential is present. The internal collector
token is distinct and stays private to API/collector.

For per-client limits, provision `PROXY_TOKEN_FILE` from a separate random
32-byte base64url secret shared only by Web and API. Set
`TRUSTED_REVERSE_PROXIES` to the comma-separated addresses or narrow CIDRs of
trusted ingress as seen by Web (verify after Docker NAT). Ingress must overwrite
or append the verified peer to `X-Forwarded-For` and set `X-Forwarded-Proto`;
never pass client headers through unmodified. Untrusted peers are keyed by
socket address. Do not trust a shared Docker host or broad CIDR if untrusted
clients can reach the Web bind directly through it. Keep the Web bind private
and verify separate clients are counted separately before exposing traffic.

## Preservation and cutover

Canonical source database is approximately 3.88GB; do not read it into one
Buffer for hashing. Use three-services/backup.cjs with explicit source and
fresh destination inside the API container. It uses SQLite backup, pins a read
transaction and streams SHA256. Verify the receipt, record counts, evidence,
pending proposals, schedules and private state before server transfer. Never
copy only the live SQLite main file while ignoring WAL.

Keep original volumes and measurement secrets. Pause/stop old collection and
measurement executors, drain or retain leases, then capture paired SQLite and
collector-state backups from the stopped stack. Follow the [backup, restore and
rollback procedure](README.md#backup-restore-and-rollback) to copy both into
new project-scoped volumes, attest the database offline against the trusted
`AIRPORTS_RESTORE_SHA256`, and restore private bind files separately. The public
overlay forces restore; a missing/incorrect source or absent publication fails
startup without importing the bundled seed. Do not release work, bypass
checkpoints, or enable payments. Preserve both projects on rollback.

## Automatic collection, review and frontend update

The persisted controller already schedules weekly work in standalone mode.
Each site keeps its configured parser/session/checkpoint. Captures produce
versioned proposals; only reviewed proposals enter catalogDb.sync(). The API
also reconciles approved data every 30 seconds with the existing publication
worker so failures can retry. No new semantic auto-approval policy is
introduced. Alerts are off by default; only use the [optional alert
overlay](README.md#optional-alert-delivery) with a destination-restricted
network and approved HTTPS URL file. Never test against the real receiver.

Build the frontend once after the public API has been verified:

Set `PUBLIC_WEB_HOSTS`, `PUBLIC_API_HOST`, `ADMIN_HOST`, and `FRONTEND_ORIGIN` in the runtime environment when deploying publicly.

Live mode calls public GET endpoints directly with credentials omitted; it
does not load static catalog archives or silently substitute old data on API
failure. The current visible tab polls publication identity every 60 seconds
and reloads the shown data when the approved snapshot changes. Static archived
evidence remains retained, but new approved data needs no export or rebuild.
Publish that one configuration change only after successful API DNS/TLS/CORS
acceptance. Keep current static frontend functional until then.

## Acceptance

1. Original services and frontend healthy, restore backup integrity passed.
2. API/Web liveness and readiness pass. Collector reports fresh heartbeat and
   local Chromium health; verify activation is still off before authorization.
   Only the Web localhost port is published.
3. Real configured site capture executed by target collector; checkpoint or
   proposal retained, original body/time kept. No synthetic data counted.
4. Inspect an actual proposal against evidence; version-matched review then
   publication. Unapproved material must remain absent from public catalog.
5. Anonymous public API 200 and exact CORS; admin unauthenticated 401; cross-host
   management/internal routes denied; cross-site writes denied.
6. Public frontend browser sees the changed approved snapshot without manual
   export or rebuilding, over valid HTTPS without ChatGPT login.
7. Restart target containers and verify persisted jobs/checkpoint recovery;
   no duplicate executor. Recheck existing services.

Local-only receipts already exist in outputs/sites-hangxiang-20261116/:
DOCKER_GATEWAY_LOCAL_20261117.json (10 real API gateway checks),
LIVE_API_DOCKER_20261117.json (live frontend module reads real Docker data).
They are NOT public-host or complete collection/review/publication acceptance.
