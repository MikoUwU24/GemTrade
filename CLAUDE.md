# CLAUDE.md

Agent-specific notes for working in this repo. **Read `README.md` first** — it owns architecture, setup commands and env vars. This file carries only agent-relevant gotchas not in the README.

## Quick orientation

- **At task start**, read `docs/superpowers/archive/README.md` — the living as-built record (inventory + cross-refs). Open the domain doc(s) matching your task before designing; the code is source of truth, so grep-verify names before relying on a doc.
- Stack: _TODO — fill in once chosen (framework, DB, hosting)._
- Local setup → `README.md`.
- Type-check / lint / test / build: `pnpm type-check`, `pnpm lint`, `pnpm test`, `pnpm build` (turbo). `/ci-test` runs the whole CI flow locally and fixes failures.

## Code conventions

_TODO — add per-app conventions as they emerge (routing, data fetching, state, shared types location)._

- Shared TS types / validators / constants → `packages/shared/` (once created).

## Operational gotchas

_TODO — record non-obvious traps here as you hit them (env vars, ports, migrations, deploy quirks)._

## Working norms with this user

- Never push without explicit approval. Local commits / branches OK; the user pushes themselves after verifying.
- **Before any push / PR / merge of feature work**, invoke the `archive-before-push` skill: update the matching `docs/superpowers/archive/` doc + README to what actually shipped, commit as a `docs:` chunk, then push. Archive update is part of "done", not cleanup.

## Clean-code rules

Three vehicles, single source of truth per rule:

- **ESLint** (`packages/eslint-config`) — mechanical rules. Presets: `base`, `react`.
- **`.claude/rules/`** — always-on judgment rules. AGENTS.md references the index.
- **`.claude/skills/clean-code`** — on-demand depth + before/after examples + review checklist.

Sources: ryanmcdermott/clean-code-javascript, ipenywis/react-solid.

Carve-outs (documented in `.claude/rules/90-carve-outs.md`): Next.js route props, setup scripts.

## Agent tooling in this repo

- `.claude/hooks/lint-changed-file.sh` (PostToolUse) — ESLints every file Claude writes/edits with `--max-warnings 0` and feeds failures back. Needs `jq` + `pnpm` on PATH.
- Skills: `clean-code`, `archive-before-push`, `figma-to-components`. Command: `/ci-test`.
- `skills-lock.json` — pinned third-party skills (obra/superpowers, stop-slop, webapp-testing, understand-anything).
