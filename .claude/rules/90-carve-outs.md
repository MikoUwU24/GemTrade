# Carve-Outs

Documented framework patterns that are exempt from specific rules. These are encoded as per-file glob overrides in the ESLint presets, NOT as inline `// eslint-disable` comments. If you're tempted to add a new carve-out, propose it as a spec change first.

## Next.js route handlers / pages / layouts — `**/app/**/page.tsx`, `**/app/**/layout.tsx`, `**/app/**/route.ts`
- RSC props (`params`, `searchParams`, `request`, `children`) are dependency-injection at build/request time, not violation of DIP or ≤3-args.
- Rules disabled: `max-params`.

## Setup / seed scripts — `scripts/**`
- Imperative one-shot scripts with intentional side effects (idempotent setup).
- Rules disabled: `complexity`, `max-lines-per-function`, `no-magic-numbers`, `sonarjs/no-duplicate-string`.

## Per-line `eslint-disable-next-line` waivers
Allowed for one-off genuine exceptions. Must include a reason: `// eslint-disable-next-line <rule> -- <reason>`. PR review rejects waivers without a reason.

## Vendored / generated code
Excluded or tolerated by tool configuration, never by inline disables. Each is described as it is actually configured today.
- `apps/web/src/components/ui/**` — vendored shadcn output, regenerated rather than hand-edited. Skipped by ESLint via `globalIgnores` in `apps/web/eslint.config.mjs`; still type-checked by `tsc`.
- `packages/contracts/generated/**` — JSON Schema and the indicator catalog emitted from the contracts source (`pnpm contracts:check` verifies they are current). Skipped by ESLint via `ignores` in `packages/contracts/eslint.config.mjs`.
- `data/src/gemtrade_data/contracts/_generated.py` — pydantic models from `datamodel-code-generator`. Not excluded: ruff and mypy run on it like any other file, and the generator output must pass them.
- `packages/db/src/schema.ts` — `kysely-codegen` output. Not excluded: ESLint and `tsc` run on it like any other file, and the generator output must pass them.

## Rule configuration (not a carve-out)
- `unicorn/prevent-abbreviations` sets `replacements: { params: false }` in `packages/eslint-config/base.mjs`. `params` is the domain term for indicator parameters, and `allowList` only matches whole names, so this also permits compounds such as `indicatorParamsSchema`.
