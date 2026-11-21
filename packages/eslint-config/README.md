# @gemtrade/eslint-config

Shared ESLint flat-config presets for the GemTrade monorepo.

## Presets

- `@gemtrade/eslint-config/base` — TS + clean-code-js mechanical rules. Use in shared packages and scripts.
- `@gemtrade/eslint-config/react` — `base` + React + react-solid lintable rules. Use in React apps.

Framework carve-outs (see `.claude/rules/90-carve-outs.md`) go in each app's own `eslint.config.mjs` as `files:` glob overrides.

## Per-rule waivers

Prefer per-line `// eslint-disable-next-line <rule> -- <reason>` over file-wide or global disables.
Carve-outs for framework patterns are encoded in config, not in source files.

## Smoke test

`pnpm --filter @gemtrade/eslint-config smoke` lints `fixtures/`, which intentionally violate rules.
