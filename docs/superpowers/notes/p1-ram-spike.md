# P1 RAM spike (technical-design §9 #3)

Date: 2026-11-23. Machine: laptop, Docker Desktop VM limited to 7.75 GiB. Samples: `docker stats --no-stream` every 10 s from before launch to after the run (~1,740 lines, about 43 min), plus a separate API measurement.

## What ran

Full `nightly_eod` launched from inside Compose (`dagster job launch`, queued by the daemon): `seed_instruments` 0.5 s, `refresh_daily` 27 min (DNSE, ~1,540 symbols), `compute_indicators` 3 min 47 s, `build_calendar` 0.3 s. Run status SUCCESS, 3 asset checks passed on the dev DB. Dagster step workers run as subprocesses inside the `dagster-daemon` container, so "run container" memory is part of the daemon figure.

## Results (MiB, docker stats MEM USAGE, includes page cache)

| Process | Idle / start | Peak during run | Idle after run | Architecture §8 budget |
|---|---|---|---|---|
| postgres | 87 | 1,538 | 1,499 | 2,048 |
| valkey | 12 | 12 | 11 | 256 |
| dagster-webserver | 451 (first sample, startup) | 451 | 248 | Dagster total ~1,200 |
| dagster-daemon (+ run subprocesses) | 229 | 751 | 347 | (in Dagster total) |
| apps/api (node, outside Docker) | 92 | 165 | 165 | 300 |

Dagster total (webserver + daemon) peak: ~1,200 MiB if both peaks coincide (751 + 451), idle ~600 MiB. That matches the ~1.2 GB budget. Postgres growth comes from `compute_indicators` (3.5 M rows); the figure includes kernel page cache and is below the 2 GB budget.

API: `node apps/api/dist/server.js`, RSS 94,064 KB after start, 168,976 KB peak after 200 sequential `GET /api/v1/bars?symbol=FPT&limit=1000` (91 KB response each), 168,928 KB at the end. Measured while the Dagster run was active.

Sum of peaks: 1,538 + 12 + 1,200 + 165 ≈ 2.9 GB, inside the 8 GB machine budget. No change to architecture §8.

## Limits of this spike

- `processor`, `ingestor`, `worker` and `archiver` do not exist yet, so the "replay x10" load from the spec was not measured. Only Postgres, Valkey, Dagster and the API were.
- Only one nightly run was sampled; the API load ran against idle-ish Postgres alongside the Dagster run, not under a realtime tick stream.
- docker stats numbers include page cache; the API figure is RSS via `ps`.
- Follow-up: re-measured with replay x10 plus `ingestor`/`processor`/`archiver`, `/ws` gateway and 20 `/board?group=HOSE` tabs in P2.11 (S4) — see [`docs/superpowers/notes/p2-ram-remeasure.md`](p2-ram-remeasure.md) (in-session total ~2.4 GiB, EOD coincident peak ~3.4 GiB, 400-row board 58.7–60.0 FPS).
