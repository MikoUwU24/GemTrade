---
name: clean-code
description: Use when reviewing code, refactoring an existing module, or implementing significant new features. Loads the full clean-code rule catalog with before/after examples and a code-review checklist. Sources: ryanmcdermott/clean-code-javascript and ipenywis/react-solid, adapted for the GemTrade repo.
---

# Clean-Code Skill

Mechanical rules are enforced by `@gemtrade/eslint-config`. Judgment rules live in `.claude/rules/*.md` and are always loaded via AGENTS.md. This skill adds depth: examples + a review checklist.

## How to use

1. **For reviews:** run through the [Code Review Checklist](#code-review-checklist) at the bottom.
2. **For refactors:** find the matching rule below, compare your code to the bad example, apply the good-example shape.
3. **For new code:** skim section headings, then write. Don't read end-to-end every time.

---

## Functions

### Too many parameters

ESLint rule: `max-params` (error, max 3). See `.claude/rules/20-functions.md`.

Bad:
```ts
function createBox(name: string, slug: string, kcal: number, price: number, image: string, tags: string[]) { /* ... */ }
```

Good:
```ts
type CreateBoxInput = {
  name: string;
  slug: string;
  kcal: number;
  price: number;
  image: string;
  tags: string[];
};
function createBox(input: CreateBoxInput) { /* ... */ }
```

### Flag parameter

Bad:
```ts
function render(content: string, isAdmin: boolean) {
  if (isAdmin) return renderWithControls(content);
  return renderPlain(content);
}
```

Good:
```ts
function renderForAdmin(content: string) { /* ... */ }
function renderForUser(content: string) { /* ... */ }
```

### Side effect on input

Bad:
```ts
function addItem(cart: Cart, item: Item) {
  cart.items.push(item);
}
```

Good:
```ts
function addItem(cart: Cart, item: Item): Cart {
  return { ...cart, items: [...cart.items, item] };
}
```

ESLint catches this via `no-param-reassign`.

---

## React + SOLID

### SRP — split fetching from rendering

Bad (client page that fetches in an effect — shape to avoid):
```tsx
"use client";
export default function BoxyPage() {
  const [boxes, setBoxes] = useState([]);
  useEffect(() => { fetch("/api/boxes").then(r => r.json()).then(setBoxes); }, []);
  return <div>{boxes.map(b => <BoxCard key={b.id} {...b} />)}</div>;
}
```

Good:
```tsx
// page.tsx — RSC, fetches
import { listBoxes } from "@/lib/api";
import BoxGrid from "./BoxGrid";

export default async function BoxyPage() {
  const boxes = await listBoxes();
  return <BoxGrid boxes={boxes} />;
}
```

```tsx
// BoxGrid.tsx — client, renders
"use client";
import BoxCard from "@/components/BoxCard";
export default function BoxGrid({ boxes }: { boxes: Box[] }) {
  return <div className="grid">{boxes.map(b => <BoxCard key={b.id} {...b} />)}</div>;
}
```

### ISP — narrow prop interface

Bad:
```tsx
function UserAvatar({ user }: { user: User }) {
  return <img alt={user.name} src={user.avatarUrl} />;
}
```

Good:
```tsx
function UserAvatar({ name, src }: { name: string; src: string }) {
  return <img alt={name} src={src} />;
}
```

### DIP — receive the service, don't import it

Bad:
```tsx
import { sdk } from "@/lib/api-client";
export default function AddToCart({ variantId }: { variantId: string }) {
  return <button onClick={() => sdk.store.cart.createLineItem({ variantId })}>Add</button>;
}
```

Good:
```tsx
type Props = { variantId: string; onAdd: (variantId: string) => Promise<void> };
export default function AddToCart({ variantId, onAdd }: Props) {
  return <button onClick={() => onAdd(variantId)}>Add</button>;
}
```

(The parent — typically a context-aware container — wires `onAdd` to the SDK call.)

---

## Error handling

### Silent catch

Bad:
```ts
try {
  const data = JSON.parse(raw);
  return data;
} catch (_e) {
  return null;
}
```

Good:
```ts
try {
  return JSON.parse(raw);
} catch (e) {
  logger.warn("malformed payload", { raw, err: e });
  throw new ParseError("payload not JSON", { cause: e });
}
```

ESLint catches this via `no-empty` with `allowEmptyCatch: false`.

### Lost stack

Bad:
```ts
catch (e: any) {
  throw new Error(e.message);
}
```

Good:
```ts
catch (e) {
  throw new SyncError("could not sync product", { cause: e });
}
```

---

## Comments

### Bad

```ts
// increment counter
counter++;

// TODO: fix this later
// function oldImpl() { return 1; }
```

### Good

```ts
// Payment provider caps webhook retries at 3, so this handler MUST be idempotent on payment_id.
export async function handlePaymentWebhook(payload: PaymentWebhookPayload) { /* ... */ }
```

---

## Code Review Checklist

Tick each item when reviewing a diff:

- [ ] Functions ≤3 params (or use an options object)
- [ ] No flag (boolean) parameters that fork logic
- [ ] No mutation of input parameters
- [ ] No empty catch blocks
- [ ] No `throw new Error(e.message)` (use `cause`)
- [ ] No top-level imports of concrete services inside reusable components (inject via prop/context)
- [ ] Component props interface uses the narrowest type that does the job
- [ ] Hooks at top level (no conditional `useState`/`useEffect`)
- [ ] No `useEffect` with missing deps
- [ ] No `any` (use `unknown` + narrowing, or a precise type)
- [ ] Names are intent-revealing (no `data`, `info`, `tmp` for non-trivial values)
- [ ] No commented-out code
- [ ] Comments explain WHY (constraint, invariant, gotcha), not WHAT
- [ ] No new ESLint warnings introduced (run `pnpm lint` locally)
- [ ] If touching a framework-signature file, carve-outs respected (see `.claude/rules/90-carve-outs.md`)
- [ ] If touching a Next.js page/route, RSC vs client boundary makes sense (server fetches, client renders interactive parts)

## Related

- `.claude/rules/00-index.md` — full rule index
- `packages/eslint-config/` — mechanical enforcement source
