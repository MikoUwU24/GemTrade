# Operations, Observability & Backup (merged spec + plan)

**Status:** Shipped on `main` (PR #34, 2026-12-08); `P8.2`, `P8.4` and the 🟡 remainder moved to S18. `P8.1` (🟡 — API & Worker Prometheus metrics + `monitoring` Compose profile shipped; Python metrics pending) and `P8.3` (🟡 — consistent MVCC snapshot `pg_dump` + `.counts` sidecar + retention rotation + restore drill RTO `7.25s` shipped; `wal-g` / R2 WAL archiving pending) implemented on `feat/p8-ops-security` (2026-12-08, Rulings 15–17). Verify against the files in the Architecture / File Map below before relying on this doc.

**Source files merged:**
- `docs/superpowers/plans/2026-12-07-s10-overnight.md` Part E (`P8.1`, `P8.3`, Rulings 15–17)

## Scope & Goal

1. **Prometheus Metrics on Private Listeners (`P8.1`, Ruling 15):** Expose `prom-client` metrics on isolated `${METRICS_HOST}:${METRICS_PORT}` HTTP servers for `apps/api` (default `127.0.0.1:9464`) and `apps/worker` (default `127.0.0.1:9465`), keeping public ports free of `/metrics`. On Linux with containerized Prometheus scraping `host.docker.internal`, set `METRICS_HOST` to the Docker bridge IP (e.g. `172.17.0.1`) and firewall ports `9464`/`9465`.
2. **Monitoring Compose Profile (`P8.1`, Ruling 16):** Add `prometheus`, `grafana`, and `uptime-kuma` under `profiles: ["monitoring"]` in `infra/docker-compose.yml` with pinned image versions, `127.0.0.1` bindings, provisioned Prometheus + Postgres datasources, and two Grafana dashboards (`API & realtime` and `Sức khỏe dữ liệu`).
3. **Backup Rotation & Restore Drill (`P8.3`, Ruling 17):** Pure retention planner (`backup-retention.mjs`: 7 daily + 4 Sunday weekly, pruning `.dump.counts` sidecars alongside expired dumps), `umask 077` atomic `pg_dump -Fc --snapshot=<id>` wrapper (`pg-backup.sh`) exporting consistent MVCC snapshot row counts into `<dump>.counts`, and automated throwaway-container restore drill (`restore-drill.sh`) comparing restored counts against `<dump>.counts` (verified against `gemtrade_test` even under live writes).
4. **Explicitly Deferred (`🟡` / `⬜`):** Python metrics (`P8.1`), `wal-g` / R2 continuous WAL archiving (`P8.3`), `P8.2` load testing (`replay ×60` + `k6`), and `P8.4` VPS provisioning / deploy / GHCR CI/CD.

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| Ruling 15 | **Prometheus metrics on private `${METRICS_HOST}:${METRICS_PORT}` listeners (`P8.1`):** Installed `prom-client@^15.1.3` (Apache-2.0, `pnpm licenses:check` clean) in `apps/api` and `apps/worker`. `startMetricsServer` (`apps/api/src/metrics/server.ts`, `apps/worker/src/metrics/server.ts`) binds to `METRICS_HOST` (default `127.0.0.1`) and `METRICS_PORT` (defaults: API `9464`, Worker `9465`), serving `GET /metrics` (`Cache-Control: no-store`, logging collection errors via `onError` / `console.error`) and `404` elsewhere; the public API Fastify server returns `404` for `/metrics`. Wired into real entrypoints `apps/api/src/server.ts` and `apps/worker/src/main.ts` (note: `index.ts` does not exist in this repo). API exposes `collectDefaultMetrics`, `http_request_duration_seconds` (`["method", "route", "status"]` using `request.routeOptions.url ?? "unmatched"` — never raw URLs with IDs), `ws_connections`, and `ws_frames_sent_total`. Worker exposes `collectDefaultMetrics`, `notifications_sent_total` (`["channel", "result"]` via `onDeliveryResult` in `notifier/send.ts`), `eod_job_duration_seconds` (`["job"]` via `onJobDuration` in `eod/server.ts`), and `stream_consumer_lag` (active because `apps/worker/src/matcher/bar-stream.ts` uses Redis Stream `md:bars:1m` consumer group `matcher` via `XREADGROUP`, polled every `15_000` ms with `pollStreamConsumerLag` calling `XINFO GROUPS md:bars:1m`). | Implemented (`apps/api/src/metrics/{registry,server}.ts`, `apps/api/src/server.ts`, `apps/api/src/app.ts`, `apps/api/src/ws/gateway.ts`, `apps/worker/src/metrics/{registry,server}.ts`, `apps/worker/src/main.ts`, `apps/worker/src/notifier/send.ts`, `apps/worker/src/eod/server.ts`) |
| Ruling 16 | **Monitoring Compose profile (`P8.1`):** `infra/docker-compose.yml` defines `prometheus` (`prom/prometheus:v3.2.1` on `127.0.0.1:9090`, `extra_hosts: ["host.docker.internal:host-gateway"]`, 30d TSDB retention), `grafana` (`grafana/grafana-oss:11.5.2` on `127.0.0.1:3300:3000`, `GF_USERS_ALLOW_SIGN_UP: "false"`, `GF_SECURITY_ADMIN_USER: ${GRAFANA_ADMIN_USER:-admin}`, `GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_ADMIN_PASSWORD:-}`, `GRAFANA_PG_USER: ${GRAFANA_PG_USER:-gemtrade_ro}`, `GRAFANA_PG_PASSWORD: ${GRAFANA_PG_PASSWORD:-}`, with a fail-fast entrypoint guard refusing startup when `GRAFANA_ADMIN_PASSWORD` or `GRAFANA_PG_PASSWORD` is empty so `admin/admin` and blank DB passwords are rejected without breaking non-monitoring Compose commands), and `uptime-kuma` (`louislam/uptime-kuma:1.23.16` on `127.0.0.1:3301:3001`) under `profiles: ["monitoring"]` with named volumes `prometheus_data`, `grafana_data`, `uptime_kuma_data`. `infra/monitoring/init-readonly-role.sql` provisions the least-privilege `gemtrade_ro` read-only Postgres role (`SELECT` strictly on `public.ohlcv_1d`, `public.indicators_daily`, `public.portfolio_nav_daily`, `public.job_runs`, and `gold.screener_snapshot` — never `users`/`sessions`/`auth_tokens`). `infra/monitoring/prometheus.yml` scrapes `localhost:9090`, `host.docker.internal:9464`, and `host.docker.internal:9465` every 15 s (on Linux hosts, set `METRICS_HOST=<docker-bridge-ip>` and firewall ports 9464/9465). Grafana provisions `Prometheus` (`uid: prometheus`) and `Postgres` (`uid: postgres`) datasources and loads `api-realtime.json` (10 panels) and `data-health.json` (7 panels). Validated via `docker compose -f infra/docker-compose.yml --profile monitoring config`, JSON/YAML parsing, and `gitleaks` (profile never started during implementation). | Implemented (`infra/docker-compose.yml`, `infra/monitoring/{prometheus.yml,init-readonly-role.sql}`, `infra/monitoring/grafana/provisioning/{datasources/datasources.yml,dashboards/dashboards.yml}`, `infra/monitoring/grafana/dashboards/{api-realtime,data-health}.json`, `infra/.env.example`) |
| Ruling 17 | **Backup rotation & automated restore drill (`P8.3`):** `planBackupRetention` & `pruneBackupFiles` (`scripts/ops/backup-retention.mjs`) retain the 7 most recent daily backups (latest `.dump` per UTC calendar day) and the 4 most recent Sunday weekly backups, pruning `.dump.counts` sidecars alongside expired dumps and preserving unrecognized or out-of-scope `--prefix` filenames. `scripts/ops/pg-backup.sh` sets `umask 077` (owner-only `0600`/`0700` dumps), opens a `REPEATABLE READ READ ONLY` transaction exporting a PostgreSQL snapshot (`pg_export_snapshot()`), records exact row counts for 6 key tables (`instruments`, `ohlcv_1d`, `users`, `paper_accounts`, `orders`, `seasons`) from that snapshot into `${DUMP_FILE}.counts`, runs `pg_dump --snapshot="$SNAPSHOT_ID" -Fc`, atomically moves `.tmp` outputs into place, and runs `backup-retention.mjs --prefix "$DB_NAME"`. `scripts/ops/restore-drill.sh` starts a throwaway `timescale/timescaledb:2.17.2-pg16` container named `gemtrade-restore-drill` on `127.0.0.1:0:5432` with `trap cleanup EXIT INT TERM`, waits for TCP readiness (`-h 127.0.0.1`), runs `CREATE EXTENSION IF NOT EXISTS timescaledb`, `timescaledb_pre_restore()`, `pg_restore --no-owner --no-acl`, and `timescaledb_post_restore()`, verifies restored row counts strictly against `${LATEST_DUMP}.counts` (immune to live source DB writes), and reports RTO in seconds. | Implemented (`.gitignore`, `scripts/ops/backup-retention.mjs`, `scripts/ops/backup-retention.test.mjs`, `scripts/ops/pg-backup.sh`, `scripts/ops/restore-drill.sh`) |

## Measured Restore Drill Evidence (`gemtrade_test`)

Re-executed after E4/E10 fix against `gemtrade_test` (never dev DB `gemtrade`), with a live `INSERT INTO public.seasons` injected into `gemtrade_test` between backup and restore drill:

```bash
BACKUP_DIR=/tmp/gemtrade-drill-e4 ./scripts/ops/pg-backup.sh gemtrade-postgres-1 gemtrade_test
# (live write: seasons count on live gemtrade_test incremented from 1 -> 2)
BACKUP_DIR=/tmp/gemtrade-drill-e4 ./scripts/ops/restore-drill.sh gemtrade-postgres-1 gemtrade_test
```

- **Dump & sidecar created (`0600`, dir `0700`):** `gemtrade_test_2026-12-08_034812.dump` + `.dump.counts` (snapshot `00000009-0004BE94-1`)
- **Measured RTO:** **`7.25s`**
- **6 key table counts verified against MVCC snapshot sidecar (100% `MATCH` despite live write on `seasons`):**
  - `instruments`: snapshot `1` / restored `1` — `MATCH`
  - `ohlcv_1d`: snapshot `0` / restored `0` — `MATCH`
  - `users`: snapshot `35` / restored `35` — `MATCH`
  - `paper_accounts`: snapshot `75` / restored `75` — `MATCH`
  - `orders`: snapshot `0` / restored `0` — `MATCH`
  - `seasons`: snapshot `1` / restored `1` (live DB = `2`) — `MATCH`
- **Cleanup verified:** Temporary row deleted from `gemtrade_test.seasons`; throwaway container `gemtrade-restore-drill` removed via `trap` (`docker ps -a --filter name=gemtrade-restore-drill` returned empty); `/tmp/gemtrade-drill-e4` removed.

## Deferred Items

| Item | Status | Notes |
|---|---|---|
| Python data-plane Prometheus metrics (`P8.1`) | 🟡 | API and Worker TS metrics + `monitoring` Compose profile are shipped; Python metrics (`ingestor`, `processor`, `archiver`, `RequestBudget`, Dagster) and structlog remain pending |
| `wal-g` / Cloudflare R2 continuous WAL archiving (`P8.3`) | 🟡 | Local `pg_dump` + 7-daily/4-weekly rotation + restore drill are shipped; off-host R2 PITR WAL archiving remains pending (`P8.4`) |
| `P8.2` load testing (`replay ×60` + `k6`) | ⬜ | Requires `realtime` Compose profile + full-stack soak |
| `P8.4` VPS deploy, Caddy TLS & GHCR CI/CD | ⬜ | 8 GB Hetzner CAX21 / VN VPS provisioning, Caddy reverse proxy (`TRUST_PROXY`), production SMTP, and GHCR CI/CD pipeline |

## Architecture / File Map

- **API & Worker Prometheus Metrics (`P8.1`):**
  - `apps/api/src/config.ts` (`METRICS_HOST` default `127.0.0.1`, `METRICS_PORT` default `9464`) & `apps/api/src/config.test.ts`
  - `apps/api/src/metrics/registry.ts` (`createApiMetrics`, `http_request_duration_seconds`, `ws_connections`, `ws_frames_sent_total`)
  - `apps/api/src/metrics/server.ts` (`startMetricsServer` on `host`/`port` with `onError` logging)
  - `apps/api/src/app.ts` (`registerHttpMetrics`), `apps/api/src/ws/gateway.ts` (`WsMetricsHooks`), `apps/api/src/server.ts`
  - `apps/api/src/metrics/metrics.test.ts`
  - `apps/worker/src/config.ts` (`METRICS_HOST` default `127.0.0.1`, `METRICS_PORT` default `9465`) & `apps/worker/src/config.test.ts`
  - `apps/worker/src/metrics/registry.ts` (`createWorkerMetrics`, `pollStreamConsumerLag`, `notifications_sent_total`, `eod_job_duration_seconds`, `stream_consumer_lag`)
  - `apps/worker/src/metrics/server.ts` (`startMetricsServer` on `host`/`port` with `onError` logging)
  - `apps/worker/src/notifier/send.ts` (`onDeliveryResult`), `apps/worker/src/eod/server.ts` (`onJobDuration`), `apps/worker/src/main.ts`
  - `apps/worker/src/metrics/metrics.test.ts`
- **Monitoring Compose Stack (`P8.1`):**
  - `infra/docker-compose.yml` (`prometheus`, `grafana`, `uptime-kuma` under `profiles: ["monitoring"]`)
  - `infra/monitoring/prometheus.yml`
  - `infra/monitoring/grafana/provisioning/datasources/datasources.yml`
  - `infra/monitoring/grafana/provisioning/dashboards/dashboards.yml`
  - `infra/monitoring/grafana/dashboards/api-realtime.json` (`API & realtime`, 10 panels)
  - `infra/monitoring/grafana/dashboards/data-health.json` (`Sức khỏe dữ liệu`, 7 panels)
  - `infra/.env.example` (`METRICS_HOST=`, `METRICS_PORT=`, `GRAFANA_PG_PASSWORD=`)
- **Backup & Restore Drill (`P8.3`):**
  - `.gitignore` (`backups/`)
  - `scripts/ops/backup-retention.mjs` (`planBackupRetention`, `pruneBackupFiles`, CLI `--prefix`, `--dry-run`)
  - `scripts/ops/backup-retention.test.mjs` (7 unit tests via `pnpm test:scripts`)
  - `scripts/ops/pg-backup.sh` (`umask 077`, `pg_export_snapshot()` + `.counts` sidecar + `pg_dump -Fc --snapshot` + retention pruning)
  - `scripts/ops/restore-drill.sh` (throwaway container restore + 6-table row verification vs `.counts` sidecar + RTO measurement)

## Key Gotchas

- **Grafana Postgres read-only role prerequisite:** Grafana provisions a `Postgres` datasource using `GRAFANA_PG_USER` (default `gemtrade_ro`) and `${GRAFANA_PG_PASSWORD}`. Before starting the `monitoring` profile, operators must run `infra/monitoring/init-readonly-role.sql` to create `gemtrade_ro` with least-privilege `SELECT` grants strictly on `public.ohlcv_1d`, `public.indicators_daily`, `public.portfolio_nav_daily`, `public.job_runs`, and `gold.screener_snapshot` (never granting broad `public` access to `users`, `sessions`, or token tables).
- **`METRICS_PORT` single-host note:** `infra/.env.example` leaves `METRICS_PORT=` blank as a placeholder. Both `apps/api/src/config.ts` and `apps/worker/src/config.ts` preprocess empty/whitespace `METRICS_PORT` values to `undefined` so `api` defaults to `9464` and `worker` defaults to `9465`; when overriding both processes on one host, pass distinct values per process.
- **`restore-drill.sh` TCP readiness vs `initdb` Unix socket:** `timescale/timescaledb:2.17.2-pg16`'s `docker-entrypoint.sh` starts a temporary Unix-socket-only server during `initdb` before restarting Postgres with TCP enabled. `restore-drill.sh` explicitly passes `-h 127.0.0.1` to `pg_isready` and `psql` so it never races with the shutting-down `initdb` instance; it also assumes `POSTGRES_PASSWORD=gemtrade` inside the throwaway drill container.
- **Worker `stream_consumer_lag` dependency:** `pollStreamConsumerLag` logs at `debug` level when `md:bars:1m` or group `matcher` does not exist yet (`NOGROUP` / `no such key`), so starting `worker` before `processor` or `runMatcher` creates the stream does not emit spurious warnings.
