# React + SOLID

Use alongside `40-solid.md` for the generic statements. This file covers React-specific application.

## SRP — one reason to change per component
- **A component renders OR it fetches OR it manages a form — not all three** — split into `ProductListPage` (RSC, fetch) + `ProductGrid` (client, render).
- **Extract repeated state/effect patterns into custom hooks** — `useCart`, `useDebounce`, `useMediaQuery` — counter: copy-pasting the same `useState`+`useEffect` block across three components.

## OCP — extend via props and composition
- **Accept behavior via `children`, render props, or compound components** — counter: a `Modal` that hard-codes its body via a `type` prop and grows a new branch every quarter.
- **HOC or hook for cross-cutting concerns (auth, logging, feature flags)** — don't sprinkle the same `if (!session) return null` across 20 components.

## LSP — substitutability
- **A more specialized component must remain a drop-in replacement for the general one** — `<SubmitButton>` should accept every prop `<Button>` accepts, with the same semantics.
- **Don't tighten preconditions in a subcomponent** — counter: `<DangerButton>` that throws if `onClick` is undefined when `<Button>` happily ignores it.

## ISP — small, specific prop interfaces
- **Pass the fields you use, not the whole object** — `<UserAvatar name={user.name} src={user.avatarUrl} />` not `<UserAvatar user={user} />` when only two fields are read.
- **Split big hooks** — `useFormState` + `useFormValidation` instead of one `useForm` that owns everything.

## DIP — inject dependencies
- **Server-only services come in via function parameters or imports inside server components**; client components receive callbacks (`onSubmit`, `fetcher`) from above — counter: a client component importing an API SDK directly and instantiating it at module top-level.
- **Mock-friendly: avoid `import api from '@/lib/api'` at the top of a component**; receive `api` from context or props so tests can inject a stub.

## React-specific hard rules (enforced by ESLint)
- **Hooks at top level, never in conditionals/loops** — `react-hooks/rules-of-hooks`.
- **Exhaustive dependency arrays** — `react-hooks/exhaustive-deps`.
- **No direct state mutation** — `react/no-direct-mutation-state`.
