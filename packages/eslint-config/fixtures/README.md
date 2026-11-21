# Fixtures

Smoke-test files. Each contains one minimal rule violation from the base preset.

Run via `pnpm --filter @gemtrade/eslint-config smoke` (executes `eslint --config eslint.config.mjs fixtures/`).

Expected: 3 warnings, one per file. If smoke fails, the base preset is broken.

| File | Trips |
|---|---|
| `empty-catch.ts` | `no-empty` |
| `magic-numbers.ts` | `no-magic-numbers` |
| `max-params.ts` | `max-params` |
