# Clean-Code Rules — Index

Sources: [clean-code-javascript](https://github.com/ryanmcdermott/clean-code-javascript), [react-solid](https://github.com/ipenywis/react-solid).

Mechanical rules live in `@gemtrade/eslint-config`. The files here cover judgment-call rules — read them before editing source code.

## How to use

1. Open the topical file matching your change (e.g., `50-react-solid.md` for a React component).
2. Skim the rule list. If a counter-pattern matches your code, refactor first.
3. For deeper examples or refactor checklists, invoke the `clean-code` skill.

## Topical files

| File | Topic |
|---|---|
| `10-naming.md` | Variable, function, type names |
| `20-functions.md` | Function shape, args, purity, side effects |
| `30-objects-classes.md` | Encapsulation, composition over inheritance |
| `40-solid.md` | SRP / OCP / LSP / ISP / DIP (generic) |
| `50-react-solid.md` | SOLID applied to components, hooks, props |
| `60-error-handling.md` | Catching, rethrowing, boundaries |
| `70-comments.md` | When and how to comment |
| `90-carve-outs.md` | Documented exceptions for framework patterns (Next.js, scripts) |

## Rule format

Each rule is one bullet: `[rule] — [rationale] — [counter-pattern]`. No code examples — those live in the skill.
