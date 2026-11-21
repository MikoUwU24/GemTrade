# Functions

- **Do one thing** — name = verb phrase describing the one thing — counter: `validateAndSaveAndNotify(user)`.
- **≤3 parameters** (ESLint hard limit) — more args → pass an options object — counter: `createBox(name, kcal, price, slug, tags, image)` → `createBox({ name, kcal, price, slug, tags, image })`.
- **No flag parameters** — boolean params that fork logic are two functions in a trench coat — counter: `render(html, isAdmin)` → `renderAsAdmin(html)` + `renderAsUser(html)`.
- **No side effects on inputs** — never mutate a param; return a new value — counter: `function addItem(cart, item) { cart.items.push(item) }`. Enforced by `no-param-reassign`.
- **Pure where possible** — same input → same output, no I/O — easier to test, easier to reason about.
- **Single abstraction level inside a function body** — don't mix high-level orchestration with low-level string manipulation — extract helpers.
- **Avoid negative conditionals** — `if (isEmpty)` reads better than `if (!isNotEmpty)`.
- **Replace deep conditionals with polymorphism or lookup tables** — `if/else if/else if` chains over a discriminant → strategy object or `switch`.
- **No global writes** — never mutate `window`, `globalThis`, or imported module state. Enforced by `no-global-assign`, `no-extend-native`.
- **Async/await over raw promise chains** — flatter, easier to debug.
- **Default values via destructuring or `??`** — not via `||` (breaks on falsy-but-valid values like `0` and `""`).
