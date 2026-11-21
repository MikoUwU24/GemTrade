# Naming

- **Intent-revealing names** — name tells the reader what/why, not how — counter: `data`, `info`, `tmp`, `obj`, `handle`.
- **Pronounceable names** — say it out loud without spelling — counter: `genymdhms`, `usrLstNmStr`.
- **Searchable names** — single letters only for loop indices inside ≤5-line scopes; constants get explicit names — counter: `for (let d of items)`, `setTimeout(cb, 86400000)`.
- **Consistent vocabulary** — pick one verb per concept and stick with it — counter: mixing `fetchUser` + `getUser` + `retrieveUser` in the same module.
- **No mental mapping** — readers shouldn't have to decode conventions — counter: `r` for `result`, `i, j, k` for nested loops.
- **No redundant context** — drop the prefix if the surrounding type/module already implies it — counter: `class User { userId, userName, userEmail }` → use `id, name, email`.
- **PascalCase types & components, camelCase vars & functions, UPPER_SNAKE_CASE for module-level true constants** — enforced by ESLint `@typescript-eslint/naming-convention`.

## Content language

Code identifiers stay English, whatever language the UI strings are in. Don't mix.
