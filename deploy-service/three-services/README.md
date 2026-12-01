# Three service packaging

`../compose.three-services.yaml` is a standalone replacement configuration. Do not combine it with the legacy Compose files, which define additional services. All three roles use the same locally built application image; `pull_policy: never` prevents implicit pulls.

The `api` role owns `/data/airports.sqlite`. Only this role mounts the business data volume. `collector` owns browser sessions, evidence and delivery outbox under `/collector-state`; it receives its internal API credential and measurement inputs as read-only bind mounts. `web` has no state volume and exposes fixed assets and the API reverse proxy. It uses a separate proxy identity key, not the internal token. `/internal/*` and `/collector-health` are never forwarded by the web helper.

The only published port is `127.0.0.1:${WEB_PORT:-8081}`. Use a different `docker compose -p PROJECT` and `WEB_PORT=18081` for isolated validation. By default Compose names the two volumes `${PROJECT}_airports-data` and `${PROJECT}_collector-state`; no global names or previous `AIRPORTS_DATA_VOLUME` / `COLLECTOR_STATE_VOLUME` overrides apply. An old globally named volume does not follow the project to the new configuration. Inspect actual mount names before a backup, restore or rollback, and never use `down -v` on retained deployments.

### Monitoring

| Check | What a successful response means |
| --- | --- |
| `GET /health` on API or Web | The responding process is alive; no dependency is checked. |
| `GET /ready` on API | The persisted catalog has a published snapshot and startup publication has reconciled. `503` is not a process failure. |
| `GET /ready` on Web | The required public assets are present and upstream API `/ready` responds `200`. API and Web Compose checks use `/ready`. |
| `GET /collector-health` on API (internal Bearer only) | Persisted standalone activation and a matching runtime heartbeat received since API startup, less than 3 minutes old. `activated=false` is expected when paused or running in another mode; a missing or mismatched heartbeat returns `503`. |
| Collector's Compose healthcheck | The heartbeat/activation check passes **and** Chromium launched and rendered a local page in an offline context. Its fixed status reports `activated`, `heartbeat` and `browser` separately. A healthy paused collector is not authorized to claim work; an active, healthy collector does not guarantee access to any particular site. |

The optional `node deploy-service/three-services/collector-healthcheck.cjs --measurement` check tests the authenticated measurement API and local proxy separately, without initiating measurement. Web health does not depend on the measurement proxy. Health responses never include browser errors, private URLs, account details, DB paths or heartbeat metadata.

This is a local Docker Desktop deployment. The final browser address is `http://127.0.0.1:8081`; no public hosting, DNS, TLS endpoint or Internet-facing port is configured. API joins only the internal `backend` network. Collector joins `backend` and the ordinary `egress` bridge for authorized collection. Web joins `backend` and an ordinary `ingress` bridge: Docker Desktop requires that additional bridge to publish its localhost port; an internal-only web network did not produce a usable port mapping. The ingress bridge does not publish API or collector ports.

API runs as UID/GID `1000:1000`. Before its first start, initialize the new business volume for that owner, with the data directory mode `0700` and canonical `airports.sqlite` mode `0600`. Check effective ownership and permissions inside Linux; host Windows ACLs do not establish container volume permissions. Never loosen database permissions to work around an incorrectly initialized volume.

Set `INTERNAL_TOKEN_FILE`, `ADMIN_TOKEN_FILE`, `PROXY_TOKEN_FILE`, `MEASUREMENT_AUTH_DIR`, `MEASUREMENT_PROXY_CONFIG` and `MIHOMO_BINARY_FILE` to approved host files/directories before startup. The variables contain paths, never credential values. Missing paths fail instead of creating empty directories. Do not commit those private inputs. Bind paths are resolved relative to `deploy-service`, the Compose file directory. The binary default points to the already retained Linux Mihomo v1.19.34 carrier.

Collector runtime controls come only from the API's persisted state; starting a container is not authorization to enable sampling. Set `MEASUREMENT_PROXY_PORT` to the verified configuration's loopback proxy port and `WEBSITE_CREDENTIALS_FILE` to the approved existing website credentials JSON, mounted read-only. Prepare and verify the migrated SQLite file before cutover. This packaging does not itself perform a migration, change controls or start a sampler.

### Backup, restore and rollback

1. Confirm the source project and the exact two mounts. Pause collection/scheduling and measurements, let leases or outbox deliveries settle, then stop the old collector and API writers. Capture a matched backup of both volumes from this stopped point. For the DB, use `node deploy-service/three-services/backup.cjs /data/airports.sqlite /private-backup/airports.sqlite` in a maintenance container with the source and private backup directory mounted. The tool takes a SQLite snapshot (including committed WAL data) and writes a streamed SHA-256/integrity receipt; never copy only the live main database file. For first migration from split DBs, keep the original catalog, measurement and discovery backups and use `lib/unified-database-migration.cjs` on consistent standalone copies. Retain source hashes, migration journal, evidence/count attestations and a separately recorded SHA-256 of the resulting canonical file.
2. Archive the stopped `collector-state` volume separately from a read-only mount. Include the whole tree: `browser-sessions`, `web-evidence`, `outbox` (including held/pending payloads), `home`, and hidden files. Preserve ownership/modes, checksum the archive, and record its matching database backup in the private backup inventory. The archive may contain credential/session material and raw evidence; protect it as you do the database. Keep secret bind files separate. If migrating older collectors, preserve their original state and only transfer formats verified compatible with the new runner; reconcile or hold pending deliveries rather than replaying them into an unrelated database.
3. Restore copies into **fresh** volumes under a new project name and unused port, not the original mounts. Check the archive checksum and paths before extracting to the empty collector volume; verify matching counts, receipt directories and private ownership/modes. Copy the approved canonical DB alone (no live `-wal`, `-shm` or `-journal`) to the new API volume, then, before starting services and as the API UID, run:

   ```sh
   node deploy-service/three-services/database-origin.cjs /data/airports.sqlite "$AIRPORTS_RESTORE_SHA256"
   ```

   `AIRPORTS_RESTORE_SHA256` must come from the **trusted source** backup receipt or migration artifact inventory, not from hashing whatever file happens to exist in the target. The tool locks the staged SQLite file, checks its input SHA-256, canonical schema, nonempty publication and SQLite integrity, then records the original hash in that copy. Keep the source artifact/receipt immutable. Leave the same `AIRPORTS_RESTORE_SHA256` set for API startup and normal restarts; the value identifies the original artifact, not the now-live SQLite file's changing bytes. For recovery from a later backup, use that backup's trusted hash, attest its staged copy offline, and update the target configuration. Never attest a running or old source database.
4. The entrypoint and Compose default to `AIRPORTS_STARTUP_MODE=restore`. A missing database, missing/mismatched source hash, missing attestation or absent published catalog fails before the API opens write connections. Restore mode reconciles the verified DB's snapshot and approved changes without consuming bundled catalog inputs or seeding collector profiles. For a disposable local check only, explicitly set `AIRPORTS_STARTUP_MODE=local-seed` on the base Compose stack or native CLI; do not use this on a production mount. The public overlay forces restore mode.
5. Validate Web/API health and readiness, admin auth, private-route denial, matching catalog/evidence hashes and paused collector plus Chromium health first. Check restored execution settings/owner, queues, and held/outbox items before starting the collector: even while new work is paused, runtimes may recover pending submissions as permitted by persisted state. Do not enable either sampler or release queued work without separate authorization. Stop the original stack before any host-port cutover; never have two active writers/executor owners for the same data or targets. Keep the prior compose files, image digest, proxy/executor settings, original volumes and logs until acceptance.
6. Roll back by pausing and stopping the new project, preserving both of its volumes/logs, and restoring the previous routing and exact prior project/config/image against its matched old DB and collector state. If rolling back to a backup rather than untouched volumes, restore and verify both together as above (use the matching old stack for legacy formats). Keep prior owners paused until verified. Do not point legacy code at unified data, attach the new outbox to an old database, or merge post-cutover writes blindly; review new retained evidence and pending deliveries explicitly.

### Optional alert delivery

The default API network is internal. To enable HTTPS webhook delivery, attach `../compose.ops-alerts.yaml` **only** after provisioning a dedicated, pre-existing `OPS_ALERT_EGRESS_NETWORK` with host-managed egress restricted to the approved receiver and the minimum DNS/TLS support it needs. The overlay does not configure that firewall; do not substitute an unrestricted shared bridge. Supply the approved HTTPS URL via private, read-only file path `OPS_ALERT_WEBHOOK_URL_FILE` (UID 1000 readable). Compose binds it only into the API; do not put its contents into Compose/environment dumps or logs. Native three-service API processes can also configure `OPS_ALERT_WEBHOOK_URL`, not both sources. Only the notifier uses the configured URL, with no redirects, a bounded timeout and per-key cooldown, and sends fixed publication failure codes (sync, heartbeat, worker unavailable), not raw errors or secrets. Webhook failures only log a redacted delivery status and do not interrupt publication. For validation, use the isolated loopback HTTPS fixture in `tests/batch3-auto-ops-alerts.test.cjs`; do not send a test alert to the real receiver.

The free `codex-auto-review` tool was not available in the connected tool inventory or local command discovery for this acceptance run; its free conditions therefore could not be verified. The executed tests and runtime checks are validation evidence, not a replacement code review. No paid review service was used.

Safe syntax check from the repository root:

```powershell
$env:MEASUREMENT_PROXY_PORT = '7890'
$env:WEBSITE_CREDENTIALS_FILE = './data/three-services/website-credentials.json'
docker compose -f deploy-service/compose.three-services.yaml config --services
node scripts/verify-deploy-catalog.cjs
node --test tests/three-services-web.test.cjs tests/three-services-packaging.test.cjs
```

Expected service names are exactly `api`, `collector`, `web`. The repository input contains 215 records. Cold start publishes 207 after applying the curation manifest to archive 8 records. The tests use temporary local HTTP listeners and do not access private data or external sites.
