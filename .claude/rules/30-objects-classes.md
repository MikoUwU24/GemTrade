# Objects & Classes

- **Prefer plain objects + functions over classes** — for our domain (cart, box, recipe), data + helpers is usually clearer than a class hierarchy.
- **When you do use a class, prefer composition over inheritance** — `class GiftCardBox extends Box` is suspect; consider `Box` accepting a `pricingStrategy` instead.
- **Encapsulate mutable state** — expose explicit methods or actions; don't let outside code reach in and rewrite fields.
- **Use TypeScript `readonly` aggressively** — model immutability in types instead of in runtime guards.
- **No method chains that return mixed types** — fluent builders are fine when each `.foo()` returns `this`; chains that hop between unrelated types confuse readers.
- **Prefer narrow types** — `{ name, email }` not `(user: User)` when the function uses only those two fields. See `50-react-solid.md` for the React-specific form.
- **No `any`** — use `unknown` at boundaries and narrow with type guards. `@typescript-eslint/no-explicit-any` is warn-only during PR 1; treat each warning as a real defect to address.
