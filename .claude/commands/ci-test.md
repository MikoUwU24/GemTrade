---
description: Run the ci.yml flow locally (lint · type-check · test · build), report each step, and fix any failures
allowed-tools: Bash, Read, Edit, MultiEdit, Write, Grep, Glob, TodoWrite
---

# /ci-test — run CI locally and fix failures

Replicate `.github/workflows/ci.yml` on this machine, in this worktree, step by step.
Run each step in order. Quote real output. On a failure: **stop, diagnose, fix, re-run that step**, then continue. Do not skip a failing step.

## CI environment

Export these before every step (mirrors ci.yml `env:`):

```bash
export TURBO_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 HUSKY=0
```

Package manager is pinned: `pnpm@9.15.4`, Node 20.

## Steps (run in this exact order)

Create a TodoWrite list with one item per step, then work through it.

1. **Install** — `pnpm install --frozen-lockfile`
   - If lockfile is out of date, that is a real failure: fix `pnpm-lock.yaml` with `pnpm install` (no `--frozen-lockfile`), explain the drift, then re-run frozen to confirm.
2. **Lint** — `pnpm lint`
   - Zero warnings allowed (`--max-warnings 0`).
3. **Type-check** — `pnpm type-check` (`turbo type-check`)
4. **Unit tests** — `pnpm test` (`turbo test`), then `pnpm --filter @gemtrade/data test:perf` alone
5. **Build** — `pnpm build` (`turbo build`)

## Fix loop

For each failing step:

1. Read the failing command's full output — quote the exact error and file:line.
2. Find root cause (read the offending file; don't pattern-match the message).
3. Apply the smallest fix that respects `.claude/rules/` (naming, functions, error-handling, no `any`, etc.). Heed the carve-outs in `.claude/rules/90-carve-outs.md`.
4. Re-run **only** the failed step to confirm green.
5. Resume the remaining steps from where you left off.

Turbo caches passing tasks — a fix in one package re-runs only the affected tasks. Use `--force` only if you suspect a stale cache (`pnpm test -- --force`).

## Done criteria

All five steps green in one clean pass with the CI env vars set. Report a short table: step → pass/fail → what was fixed (if anything). Do not commit or push — leave that to the user.
