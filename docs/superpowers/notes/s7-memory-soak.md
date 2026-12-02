# S7 Task F5 — Offline Replay Memory Soak (2026-12-01)

## Setup

- **Source:** `/bronze/replay-out/dnse-2026-11-30.parquet` (4.4 MiB, built from the 2026-11-30 live DNSE bronze ticks)
- **Ingest command:** `gemtrade-data ingest --primary replay --standby none --replay-file /bronze/replay-out/dnse-2026-11-30.parquet --replay-speed 60 --replay-market HOSE --session always` (loops continuously; 1 full ~6 h session ≈ 6 min wall time → ~20 simulated sessions over 2 h)
- **Processor:** `gemtrade-data process --clock replay`
- **Archiver:** `gemtrade-data archive` (writing to an isolated `/tmp/soak-bronze` directory inside the container so the live `gemtrade_bronze` volume is untouched)
- **Valkey:** isolated db `10` (flushed before and after soak; `--maxmemory 256mb --maxmemory-policy noeviction`), no API/worker/tests running
- **Sampling:** `docker stats --no-stream` every 60 s for 122 min (123 samples, `2026-12-01T03:31:23Z` → `05:33:23Z`); raw CSV kept gitignored at `.superpowers/sdd/s7/f5-soak.csv`.

## Summary Table

| Service | Start (`t=0m`) | After 30 min | After 1 h | After 2 h (`t=120m`) | End (`t=122m`) | Post-warmup range (`30..122m`) | OLS Slope (`30..122m`) | Pass (`< 5 MiB/h`) |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `ingestor` | 656.80 MiB | 658.10 MiB | 658.20 MiB | 657.80 MiB | 658.30 MiB | 657.50–659.20 MiB | **+0.16 MiB/h** | ✅ |
| `processor` | 58.21 MiB | 58.09 MiB | 57.90 MiB | 58.16 MiB | 58.14 MiB | 57.64–58.86 MiB | **+0.05 MiB/h** | ✅ |
| `archiver` | 88.03 MiB | 164.40 MiB | 162.20 MiB | 168.50 MiB | 168.30 MiB | 152.90–171.50 MiB | **+2.83 MiB/h** | ✅ |
| `valkey` | 105.50 MiB | 175.60 MiB | 222.80 MiB | 234.00 MiB | 234.60 MiB | 175.60–234.80 MiB | plateau at ~234 MiB | ✅ (stream caps hold, 0 OOM) |

## Observations

1. **No unbounded Python leak in `ingestor`, `processor`, or `archiver`:** After the 30-minute warm-up window, all three Python services stayed well under the `< 5 MiB/h` pass threshold (`+0.16`, `+0.05`, `+2.83 MiB/h`). The morning RSS ramp seen on 2026-11-30 (`ingestor` 64 → 132 MiB, `archiver` 55 → 101 MiB) is normal warm-up / buffer & PyArrow memory-pool high-water stabilization rather than an unbounded leak.
2. **`ingestor` baseline in replay mode:** Ingestor starts at ~657 MiB in `--primary replay` mode because the replay source loads the Parquet file's tick table into memory once for looping; RSS stayed completely flat (`657.5–659.2 MiB`) across ~20 loops.
3. **`archiver` sawtooth:** Archiver stabilizes in the 153–171 MiB band as its 50,000-row batch buffer fills and flushes to Parquet.
4. **`valkey` stream caps:** Valkey memory grew during the first hour until `md:ticks` (`MAXLEN ~ 2,000,000`) and `md:bars:1m` (`MAXLEN ~ 1,000,000`) reached their caps, then flattened at ~234 MiB (below the 256 MiB `noeviction` ceiling) with zero OOM errors. Note that 234 / 256 MiB leaves ~22 MiB headroom when both streams are completely full, so production VPS sizing should keep `maxmemory >= 512mb` (or tune `md:ticks` `MAXLEN` down if RAM is tight).
