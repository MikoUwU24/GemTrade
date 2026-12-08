# Operations, Observability & Backup (merged spec + plan)

**Status:** `P8.1` (🟡 — API & Worker Prometheus metrics + `monitoring` Compose profile shipped; Python metrics pending) and `P8.3` (🟡 — `pg_dump` backup rotation + restore drill RTO `3.53s` shipped; `wal-g` / R2 WAL archiving pending) implemented on `feat/p8-ops-security` (2026-12-08, Rulings 15–17). Verify against the files in the Architecture / File Map below before relying on this doc.

**Source files merged:**
- `docs/superpowers/plans/2026-12-07-s10-overnight.md` Part E (`P8.1`, `P8.3`, Rulings 15–17)

## Scope & Goal

1. **Prometheus Metrics on Private Listeners (`P8.1`, Ruling 15):** Expose `prom-client` metrics on isolated `127.0.0.1:${METRICS_PORT}` HTTP servers for `apps/api` (default `9464`) and `apps/worker` (default `9465`), keeping public ports free of `/metrics`.
2. **Monitoring Compose Profile (`P8.1`, Ruling 16):** Add `prometheus`, `grafana`, and `uptime-kuma` under `profiles: ["monitoring"]` in `infra/docker-compose.yml` with pinned image versions, `127.0.0.1` bindings, provisioned Prometheus + Postgres datasources, and two Grafana dashboards (`API & realtime` and `Sức khỏe dữ liệu`).
3. **Backup Rotation & Restore Drill (`P8.3`, Ruling 17):** Pure retention planner (`backup-retention.mjs`: 7 daily + 4 Sunday weekly), atomic `pg_dump -Fc` wrapper (`pg-backup.sh`), and automated throwaway-container restore drill (`restore-drill.sh`) verified against `gemtrade_test`.
4. **Explicitly Deferred (`🟡` / `⬜`):** Python metrics (`P8.1`), `wal-g` / R2 continuous WAL archiving (`P8.3`), `P8.2` load testing (`replay ×60` + `k6`), and `P8.4` VPS provisioning / deploy / GHCR CI/CD.

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| Ruling 15 | **Prometheus metrics on private `127.0.0.1` ports (`P8.1`):** Installed `prom-client@^15.1.3` (Apache-2.0, `pnpm licenses:check` clean) in `apps/api` and `apps/worker`. `startMetricsServer` (`apps/api/src/metrics/server.ts`, `apps/worker/src/metrics/server.ts`) binds strictly to `127.0.0.1:${METRICS_PORT}` (defaults: API `9464`, Worker `9465`), serving `GET /metrics` (`Cache-Control: no-store`) and `404` elsewhere; the public API Fastify server returns `404` for `/metrics`. Wired into real entrypoints `apps/api/src/server.ts` and `apps/worker/src/main.ts` (note: `index.ts` does not exist in this repo). API exposes `collectDefaultMetrics`, `http_request_duration_seconds` (`["method", "route", "status"]` using `request.routeOptions.url ?? "unmatched"` — never raw URLs with IDs), `ws_connections`, and `ws_frames_sent_total`. Worker exposes `collectDefaultMetrics`, `notifications_sent_total` (`["channel", "result"]` via `onDeliveryResult` in `notifier/send.ts`), `eod_job_duration_seconds` (`["job"]` via `onJobDuration` in `eod/server.ts`), and `stream_consumer_lag` (active because `apps/worker/src/matcher/bar-stream.ts` uses Redis Stream `md:bars:1m` consumer group `matcher` via `XREADGROUP`, polled every `15_000` ms with `pollStreamConsumerLag` calling `XINFO GROUPS md:bars:1m`). | Implemented (`apps/api/src/metrics/{registry,server}.ts`, `apps/api/src/server.ts`, `apps/api/src/app.ts`, `apps/api/src/ws/gateway.ts`, `apps/worker/src/metrics/{registry,server}.ts`, `apps/worker/src/main.ts`, `apps/worker/src/notifier/send.ts`, `apps/worker/src/eod/server.ts`) |
| Ruling 16 | **Monitoring Compose profile (`P8.1`):** `infra/docker-compose.yml` defines `prometheus` (`prom/prometheus:v3.2.1` on `127.0.0.1:9090`, `extra_hosts: ["host.docker.internal:host-gateway"]`, 30d TSDB retention), `grafana` (`grafana/grafana-oss:11.5.2` on `127.0.0.1:3300:3000`, `GF_USERS_ALLOW_SIGN_UP: "false"`, `GRAFANA_PG_USER: ${GRAFANA_PG_USER:-gemtrade_ro}`, `GRAFANA_PG_PASSWORD: ${GRAFANA_PG_PASSWORD:-}`), and `uptime-kuma` (`louislam/uptime-kuma:1.23.16` on `127.0.0.1:3301:3001`) under `profiles: ["monitoring"]` with named volumes `prometheus_data`, `grafana_data`, `uptime_kuma_data`. `infra/monitoring/prometheus.yml` scrapes `localhost:9090`, `host.docker.internal:9464`, and `host.docker.internal:9465` every 15 s. Grafana provisions `Prometheus` (`uid: prometheus`) and `Postgres` (`uid: postgres`) datasources and loads `api-realtime.json` (10 panels) and `data-health.json` (7 panels). Validated via `docker compose -f infra/docker-compose.yml --profile monitoring config`, JSON/YAML parsing, and `gitleaks` (profile never started during implementation). | Implemented (`infra/docker-compose.yml`, `infra/monitoring/prometheus.yml`, `infra/monitoring/grafana/provisioning/{datasources/datasources.yml,dashboards/dashboards.yml}`, `infra/monitoring/grafana/dashboards/{api-realtime,data-health}.json`, `infra/.env.example`) |
| Ruling 17 | **Backup rotation & automated restore drill (`P8.3`):** `planBackupRetention` (`scripts/ops/backup-retention.mjs`) retains the 7 most recent daily backups (latest `.dump` per UTC calendar day) and the 4 most recent Sunday weekly backups, preserving unrecognized or out-of-scope `--prefix` filenames. `scripts/ops/pg-backup.sh` runs `docker exec "$CONTAINER" pg_dump -U "$PG_USER" -Fc "$DB_NAME"` into a `.tmp` file, atomically moves it to `${BACKUP_DIR}/${DB_NAME}_YYYY-MM-DD_HHMMSS.dump` (UTC), and runs `backup-retention.mjs --prefix "$DB_NAME"`. `scripts/ops/restore-drill.sh` starts a throwaway `timescale/timescaledb:2.17.2-pg16` container named `gemtrade-restore-drill` on `127.0.0.1:0:5432` with `trap cleanup EXIT INT TERM`, waits for TCP readiness (`-h 127.0.0.1`), runs `CREATE EXTENSION IF NOT EXISTS timescaledb`, `timescaledb_pre_restore()`, `pg_restore --no-owner --no-acl`, and `timescaledb_post_restore()`, verifies row counts across 6 key tables (`instruments`, `ohlcv_1d`, `users`, `paper_accounts`, `orders`, `seasons`), and reports RTO in seconds. | Implemented (`.gitignore`, `scripts/ops/backup-retention.mjs`, `scripts/ops/backup-retention.test.mjs`, `scripts/ops/pg-backup.sh`, `scripts/ops/restore-drill.sh`) |

## Measured Restore Drill Evidence (`gemtrade_test`)

Executed in Task E5 against `gemtrade_test` (never dev DB `gemtrade`):

```bash
BACKUP_DIR=/tmp/gemtrade-drill-backups ./scripts/ops/pg-backup.sh gemtrade-postgres-1 gemtrade_test
BACKUP_DIR=/tmp/gemtrade-drill-backups ./scripts/ops/restore-drill.sh gemtrade-postgres-1 gemtrade_test
```

- **Dump created:** `/tmp/gemtrade-drill-backups/gemtrade_test_2026-12-07_201714.dump`
- **Measured RTO:** **`3.53s`**
- **6 key table counts verified (100% `MATCH`):**
  - `instruments`: source `0` / restored `0` — `MATCH`
  - `ohlcv_1d`: source `0` / restored `0` — `MATCH`
  - `users`: source `17` / restored `17` — `MATCH`
  - `paper_accounts`: source `37` / restored `37` — `MATCH`
  - `orders`: source `0` / restored `0` — `MATCH`
  - `seasons`: source `1` / restored `1` — `MATCH`
- **Cleanup verified:** Throwaway container `gemtrade-restore-drill` removed via `trap` (`docker ps -a --filter name=gemtrade-restore-drill` returned empty on both success and corrupt-archive failure drill); `/tmp/gemtrade-drill-backups` removed.

## Deferred Items

| Item | Status | Notes |
|---|---|---|
| Python data-plane Prometheus metrics (`P8.1`) | 🟡 | API and Worker TS metrics + `monitoring` Compose profile are shipped; Python metrics (`ingestor`, `processor`, `archiver`, `RequestBudget`, Dagster) and structlog remain pending |
| `wal-g` / Cloudflare R2 continuous WAL archiving (`P8.3`) | 🟡 | Local `pg_dump` + 7-daily/4-weekly rotation + restore drill are shipped; off-host R2 PITR WAL archiving remains pending (`P8.4`) |
| `P8.2` load testing (`replay ×60` + `k6`) | ⬜ | Requires `realtime` Compose profile + full-stack soak |
| `P8.4` VPS deploy, Caddy TLS & GHCR CI/CD | ⬜ | 8 GB Hetzner CAX21 / VN VPS provisioning, Caddy reverse proxy (`TRUST_PROXY`), production SMTP, and GHCR CI/CD pipeline |

## Architecture / File Map

- **API & Worker Prometheus Metrics (`P8.1`):**
  - `apps/api/src/config.ts` (`METRICS_PORT` default `9464`) & `apps/api/src/config.test.ts`
  - `apps/api/src/metrics/registry.ts` (`createApiMetrics`, `http_request_duration_seconds`, `ws_connections`, `ws_frames_sent_total`)
  - `apps/api/src/metrics/server.ts` (`startMetricsServer` on `127.0.0.1`)
  - `apps/api/src/app.ts` (`registerHttpMetrics`), `apps/api/src/ws/gateway.ts` (`WsMetricsHooks`), `apps/api/src/server.ts`
  - `apps/api/src/metrics/metrics.test.ts`
  - `apps/worker/src/config.ts` (`METRICS_PORT` default `9465`) & `apps/worker/src/config.test.ts`
  - `apps/worker/src/metrics/registry.ts` (`createWorkerMetrics`, `pollStreamConsumerLag`, `notifications_sent_total`, `eod_job_duration_seconds`, `stream_consumer_lag`)
  - `apps/worker/src/metrics/server.ts` (`startMetricsServer` on `127.0.0.1`)
  - `apps/worker/src/notifier/send.ts` (`onDeliveryResult`), `apps/worker/src/eod/server.ts` (`onJobDuration`), `apps/worker/src/main.ts`
  - `apps/worker/src/metrics/metrics.test.ts`
- **Monitoring Compose Stack (`P8.1`):**
  - `infra/docker-compose.yml` (`prometheus`, `grafana`, `uptime-kuma` under `profiles: ["monitoring"]`)
  - `infra/monitoring/prometheus.yml`
  - `infra/monitoring/grafana/provisioning/datasources/datasources.yml`
  - `infra/monitoring/grafana/provisioning/dashboards/dashboards.yml`
  - `infra/monitoring/grafana/dashboards/api-realtime.json` (`API & realtime`, 10 panels)
  - `infra/monitoring/grafana/dashboards/data-health.json` (`Sức khỏe dữ liệu`, 7 panels)
  - `infra/.env.example` (`METRICS_PORT=`, `GRAFANA_PG_PASSWORD=`)
- **Backup & Restore Drill (`P8.3`):**
  - `.gitignore` (`backups/`)
  - `scripts/ops/backup-retention.mjs` (`planBackupRetention`, CLI `--prefix`, `--dry-run`)
  - `scripts/ops/backup-retention.test.mjs` (6 unit tests via `pnpm test:scripts`)
  - `scripts/ops/pg-backup.sh` (`pg_dump -Fc` + retention pruning)
  - `scripts/ops/restore-drill.sh` (throwaway container restore + 6-table row verification + RTO measurement)

## Key Gotchas

- **Grafana Postgres read-only role prerequisite:** Grafana provisions a `Postgres` datasource using `GRAFANA_PG_USER` (default `gemtrade_ro`) and `${GRAFANA_PG_PASSWORD}`. Before starting the `monitoring` profile, operators must create `gemtrade_ro` in Postgres with `SELECT` grants on the `public` and `gold` schemas (`data-health.json` queries `public.ohlcv_1d`, `public.indicators_daily`, `public.portfolio_nav_daily`, `public.job_runs`, and `gold.screener_snapshot`).
- **`METRICS_PORT` single-host note:** `infra/.env.example` leaves `METRICS_PORT=` blank as a placeholder. Both `apps/api/src/config.ts` and `apps/worker/src/config.ts` preprocess empty/whitespace `METRICS_PORT` values to `undefined` so `api` defaults to `9464` and `worker` defaults to `9465`; when overriding both processes on one host, pass distinct values per process.
- **`restore-drill.sh` TCP readiness vs `initdb` Unix socket:** `timescale/timescaledb:2.17.2-pg16`'s `docker-entrypoint.sh` starts a temporary Unix-socket-only server during `initdb` before restarting Postgres with TCP enabled. `restore-drill.sh` explicitly passes `-h 127.0.0.1` to `pg_isready` and `psql` so it never races with the shutting-down `initdb` instance; it also assumes `POSTGRES_PASSWORD=gemtrade` inside the throwaway drill container.
- **Worker `stream_consumer_lag` dependency:** `pollStreamConsumerLag` logs at `debug` level when `md:bars:1m` or group `matcher` does not exist yet (`NOGROUP` / `no such key`), so starting `worker` before `processor` or `runMatcher` creates the stream does not emit spurious warnings.
