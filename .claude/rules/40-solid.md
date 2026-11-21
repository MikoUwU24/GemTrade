# SOLID (generic)

For React-specific application, see `50-react-solid.md`.

## Single Responsibility (SRP)
- **One reason to change** — a module, function, or class should have one axis of variation — counter: a `Box` class that knows both pricing rules and database persistence.

## Open/Closed (OCP)
- **Extend without modifying** — new behavior comes from new code (new strategy, new subclass, new plugin), not from editing existing code — counter: adding an `if (type === 'gift-card')` branch to a function every time a new product type appears.

## Liskov Substitution (LSP)
- **Subtypes honor the supertype contract** — preconditions don't get stricter, postconditions don't get looser — counter: a `ReadOnlyCart` subclass of `Cart` that throws on `addItem` instead of returning a new cart.

## Interface Segregation (ISP)
- **Depend on the narrowest type that does the job** — counter: a function that takes `(user: User)` when it only reads `user.email`. Use `{ email: string }`.

## Dependency Inversion (DIP)
- **Depend on abstractions, inject implementations** — high-level code receives its DB client, HTTP client, or clock via parameter/context, not via `import` of a concrete singleton — counter: a service that does `import { db } from './db'` and then is impossible to test in isolation.
- In our Next.js code, the standard injection points are: function parameters (server actions), `Provider` components (React context), and Next.js route props (`params`, `searchParams`).
