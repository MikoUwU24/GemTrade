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
