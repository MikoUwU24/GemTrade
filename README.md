# GemTrade

_TODO: one-paragraph description of the product._

## Stack

_TODO_

## Layout

```
apps/                 # deployable apps (each with its own eslint.config.mjs)
packages/
  eslint-config/      # @gemtrade/eslint-config — base + react presets
scripts/              # one-shot setup scripts (linted via `pnpm lint:scripts`)
docs/superpowers/     # specs/ + plans/ (local working material) → archive/ (kept as-built record)
.claude/              # agent rules, hooks, skills, commands
```

## First-time setup

```bash
pnpm install   # also installs husky pre-commit (lint-staged)
```

## Scripts

| Command | What |
|---|---|
| `pnpm dev` | Run all apps (turbo) |
| `pnpm lint` | ESLint all workspaces + scripts, zero warnings |
| `pnpm type-check` | `tsc --noEmit` per workspace |
| `pnpm test` | Unit tests per workspace |
| `pnpm build` | Production build |
