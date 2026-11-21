---
name: figma-to-components
description: Use when the user provides a Figma URL (figma.com/design/... or figma.com/file/...) and asks to extract colors, build a component, or implement a design in a React + Tailwind CSS repository. Triggers on phrases like "from this Figma", "build this component", "match this design", "extract the colors", "implement this screen", or when a Figma link appears alongside a code-output request.
---

# Figma → Component (React + Tailwind)

## Overview

Translate a Figma design (color tokens, components, or screens) into code for any **React + Tailwind CSS** repo with **maximum reuse** of:

- The repo's `tailwind.config.{js,ts,cjs,mjs}` (colors, spacing, radius, type scale, screens, plugins) **or** Tailwind v4's `@theme` block inside `app/globals.css` / `src/styles/globals.css`
- Any CSS custom-property layer that backs the Tailwind tokens (`addBase({':root': {...}})`, `:root` blocks in CSS files, design-token packages)
- The repo's existing React component library (UI primitives, layout pieces, shared components)

**Core principle:** never invent a new color, spacing value, radius, or font size if a matching Tailwind token already exists. Map first, extend tokens only with explicit user approval.

**Scope:** React (Next.js App/Pages Router, Vite, Remix, Astro islands, plain CRA) styled with Tailwind. Not for Vue / Svelte / Solid; not for CSS-in-JS / CSS Modules / Panda / vanilla-extract repos.

## When to Use

- User pastes a `figma.com/design/...` or `figma.com/file/...` URL
- User says "implement this design", "build this component from Figma", "match these colors"
- User references "the new design" with a Figma link
- User asks to add a new shared React component sourced from Figma

**Do NOT use when:**
- No Figma URL or visual reference is involved (pure refactor)
- User wants code → Figma (use `figma-generate-design`)
- The repo is not React + Tailwind (no `tailwind.config.*` or `@theme` block present)

## Workflow

```dot
digraph workflow {
    "Figma URL received" [shape=doublecircle];
    "Goal clear?" [shape=diamond];
    "Brainstorm w/ user" [shape=box];
    "Discover tailwind tokens + components" [shape=box];
    "Fetch Figma context" [shape=box];
    "Map tokens & components" [shape=box];
    "Write plan" [shape=box];
    "User approves?" [shape=diamond];
    "Execute" [shape=box];
    "Verify in browser" [shape=box];
    "Done" [shape=doublecircle];

    "Figma URL received" -> "Goal clear?";
    "Goal clear?" -> "Brainstorm w/ user" [label="no"];
    "Goal clear?" -> "Discover tailwind tokens + components" [label="yes"];
    "Brainstorm w/ user" -> "Discover tailwind tokens + components";
    "Discover tailwind tokens + components" -> "Fetch Figma context";
    "Fetch Figma context" -> "Map tokens & components";
    "Map tokens & components" -> "Write plan";
    "Write plan" -> "User approves?";
    "User approves?" -> "Execute" [label="yes"];
    "User approves?" -> "Brainstorm w/ user" [label="revisions"];
    "Execute" -> "Verify in browser";
    "Verify in browser" -> "Done";
}
```

## Phase 1 — Clarify (MANDATORY)

**REQUIRED SKILL:** Invoke `superpowers:brainstorming` before any code, discovery, or design fetch.

Confirm even if the Figma link looks self-explanatory:

1. **Deliverable shape?** New shared primitive in the UI dir, one-off section in a route/feature module, token additions only, Storybook story alongside?
2. **Fidelity?** Pixel-perfect vs. "match the spirit". Which Figma frames cover which breakpoints?
3. **State coverage?** Hover / focus / active / disabled / loading / error — which are in Figma, which must be inferred?
4. **Where does it plug in?** Target file path, route, feature module.
5. **New tokens or reuse only?** If Figma introduces a value not in the token system, **extend** or **snap** to the nearest? Default snap, ask before extend.

Output: one-paragraph confirmed goal. Do NOT proceed until user acks.

## Phase 2 — Discover Repo Conventions

Run **in parallel**. Skip nothing — Tailwind setups vary.

### 2a. Read the Tailwind config

Two patterns exist — handle both:

**Tailwind v3 (config-file repos):**
```
tailwind.config.{js,ts,cjs,mjs}
tailwind.config.*.{js,ts}
```

**Tailwind v4 (CSS-first repos):**
```
app/globals.css         (Next.js App Router)
src/styles/globals.css  (Vite/CRA)
src/app.css             (Remix)
```
Look for `@import "tailwindcss";` followed by `@theme` (or `@theme inline`) blocks declaring `--color-*`, `--font-*`, `--spacing-*` etc. There is **no JS config file** — all tokens live in CSS.

**Read the entire token surface.** Capture verbatim:
- **Colors** — every group and every shade, including any `--color-*` variables in `:root` that back the Tailwind tokens
- **Spacing** (or default Tailwind 0–96 scale if not extended)
- **Border radius**
- **Font size** (with line-height tuples) and **font family**
- **Screens / breakpoints** and **container** settings
- **Height / width / max-width / padding / margin / gap** if extended
- **Keyframes / animation / transition-property**
- **Dark mode** strategy
- **Plugins / presets** — especially custom `addBase` blocks that inject CSS custom properties

If `addBase({':root': {...}})` or a `:root { ... }` block declares `--color-*` variables, list them all. Tailwind setups often define tokens twice — once as Tailwind classes, once in `:root` as CSS vars referenced by `var(--color-*)`. Both layers must stay in sync.

If a preset is referenced (`tailwind-preset-*`), read that preset too — its tokens count.

### 2b. Find the React component library

Glob and `ls`:
```
src/components/{ui,common,layout,primitives,shared}/
src/ui/
packages/ui/src/
apps/*/components/
```

For each candidate dir:
- `ls` the file names (look for PascalCase or kebab-case `Button.tsx`, `button.tsx`, `Card.tsx`, etc.)
- Read `index.ts` / `index.tsx` re-exports if present — that's the public API
- For every primitive likely to overlap with the Figma element (button, input, textarea, select/dropdown, autocomplete, card, modal/dialog, drawer, sheet, checkbox, radio, switch/toggle, badge, chip, tooltip, popover, tabs, accordion, breadcrumb, stepper, quantity selector, skeleton, typography/heading/text), **read the actual source** — props, variants, class-composition helper, ref forwarding.

Note the class-merging helper (`clsx`, `classnames`, `cn`, `cva`, `tailwind-variants`) — match it when writing new components.

### 2c. Find code-style and conventions

```
CLAUDE.md, AGENTS.md, GEMINI.md
.prettierrc*, .editorconfig
.eslintrc*, eslint.config.*
tsconfig.json                 # path aliases
package.json                  # scripts + deps
.storybook/                   # storybook setup
```

Note path aliases (`@/components/*`, `~/ui/*`) — use them in generated imports. Detect React framework from `package.json` deps (`next`, `vite`, `@remix-run/*`, `astro`) — for Next.js App Router, decide server- vs. client-component (`'use client'` only when interactivity required).

### 2d. Find verification commands

Parse `package.json` scripts: `dev`, `build`, `lint`, `typecheck`, `storybook`, `test`. Use these in Phase 8.

## Phase 3 — Fetch Figma Context

**REQUIRED SKILL:** If `figma-use` or `/figma-use` exists in user-invocable skills, invoke it first.

Parse the URL: extract `fileKey` and `nodeId`. URLs use `-` in the nodeId; convert to `:` for the API. For `figma.com/design/:fileKey/branch/:branchKey/:fileName`, use `branchKey` as the fileKey.

Run **in parallel**:
- `mcp__figma__get_design_context` — structured layer/style/variable data + reference code
- `mcp__figma__get_screenshot` — visual reference (request `maxDimension` ≥ 1600 for fine detail)
- `mcp__figma__get_variable_defs` — design tokens (colors, spacing, type)
- `mcp__figma__get_metadata` — file/page tree (only if you need to drill in further)

(Tool names may differ in claude.ai integrations — `mcp__claude_ai_Figma__*`. Adapt to the active MCP server.)

If only a file URL was pasted with no node selected, ask which frame/component to target. Don't guess. If `get_metadata` returns too much data (e.g. a whole page), delegate the parse to a subagent so the raw dump stays out of your main context.

## Phase 4 — Map Figma Tokens → Tailwind Tokens

Build a translation table BEFORE writing any code. One row per Figma value:

| Figma value | Tailwind token | Class form | Action |
|-------------|----------------|------------|--------|
| `#08B08E` | `theme.colors.teal-500` or `--color-teal-500` | `bg-teal-500` / `text-teal-500` | reuse |
| `#7A4DFF` | — no match — | — | ASK: extend or snap |
| `16px gap` | `theme.spacing.4` or `--spacing-4` | `gap-4` | reuse |
| `14/20 font` | `theme.fontSize.body-m` | `text-body-m` | reuse |
| `radius 12px` | `theme.borderRadius.xl` | `rounded-xl` | reuse |

Rules:
- **Hex matches:** use the existing token. Prefer **semantic role aliases** (e.g. `bg-btn-primary-bg`, `text-link`, `border-input-border-default`) over raw scale tokens (`bg-primary-900`) when the use case is role-driven (button bg, input border, link color). Raw scale is OK for marketing-style sections with no semantic role.
- **CSS variable layer:** if `theme.colors.foo` is declared as `'var(--color-foo)'` (v3) or `--color-foo: var(--foo)` (v4), extending colors requires the matching `--foo` declaration in `:root` and the matching `--color-foo` declaration in `@theme inline` (or `addBase({':root': {...}})`). Mirror the pattern of existing tokens.
- **Spacing / radius / type:** snap to the nearest existing scale step unless the gap is large. Surface the delta to the user.
- **Breakpoints:** use the screens declared in `theme.screens`. Don't add new ones.
- **No close match:** stop and ask. Do NOT silently emit Tailwind arbitrary values `text-[14px]`, `p-[18px]`, `bg-[#XXXXXX]`, `rounded-[7px]`.

## Phase 5 — Map Figma Elements → React Components

For each Figma layer that looks like a UI primitive, check the discovered component library first:

| Figma element | First-try component to check |
|---------------|------------------------------|
| Any button with label | repo's `Button`, `IconButton` |
| Text field / search / password | repo's `Input`, `TextField`, `TextArea`, `PhoneInput` |
| Select / combobox / autocomplete | repo's `Dropdown`, `Select`, `Combobox`, `AutoComplete` |
| Bordered/raised container | repo's `Card`, `Surface`, `Panel`, `CardWrapper` |
| Overlay / dialog | repo's `Modal`, `Dialog`, `Sheet`, `Drawer`, `Portal` |
| Tick box / radio circle / switch | repo's `Checkbox`, `Radio`, `Switch`, `Toggle` |
| Stepper / +/- counter | repo's `QuantitySelector`, `NumberInput`, `Stepper` |
| Title / paragraph variants | repo's `Typography`, `Text`, `Heading` |
| Shimmer placeholder | repo's `Skeleton`, `Placeholder` |
| Wizard progress | repo's `StepProgress`, `Stepper`, `Progress` |
| Trail of links | repo's `Breadcrumb`, `Nav` |
| Tag / chip | repo's `Badge`, `Chip`, `Tag` |
| Inline help bubble | repo's `Tooltip`, `Popover` |
| Tab strip | repo's `Tabs`, `TabList` |
| Expandable section | repo's `Accordion`, `Disclosure` |

If the existing component is **≥80% a fit**, extend it via props/variants (use the repo's variant system — `cva`, `tailwind-variants`, or hand-rolled prop switches). Do NOT fork. If lower than 80% or no equivalent exists, flag in the plan as a new primitive and propose where it lives (same dir as siblings).

## Phase 6 — Plan

Use TaskCreate (or TodoWrite). Written plan must include:
- Files to create or modify (absolute paths)
- Token extensions if any — token name, value, file + line where it goes (`tailwind.config.*` for v3, `globals.css` `:root` + `@theme inline` for v4)
- Components reused vs. new (with props/variants)
- Storybook story if requested in Phase 1
- Verification step (route to visit, story to open, command to run)

**REQUIRED SKILL:** `superpowers:writing-plans` if change spans 2+ files. For complex multi-phase work: `claude-mem:make-plan` then `claude-mem:do`.

Wait for explicit user approval before Phase 7.

## Phase 7 — Execute

Follow conventions from Phase 2c:
- Match Prettier/ESLint config (don't reformat unrelated lines)
- Use repo path aliases (`@/components/*`) not relative spaghetti
- Server vs. client components (Next.js App Router): `'use client'` only when interactivity required — copy the pattern from sibling primitives
- Class composition: use the repo's existing `clsx` / `cn` / `cva` / `tailwind-variants` helper — do not introduce a new one
- Ref forwarding: match sibling components (`React.forwardRef` vs. ref-as-prop)
- Form stack: match what siblings use (React Hook Form + Zod, Formik, controlled inputs)
- Don't add a dependency that's not in `package.json` without asking

For multi-file work consider:
- `superpowers:subagent-driven-development` for parallel independent tasks
- `superpowers:test-driven-development` if business logic (not just markup) is added

## Phase 8 — Verify

**REQUIRED SKILL:** `superpowers:verification-before-completion`.

For UI work:
- Run the repo's dev script (discovered in 2d), open the route, exercise golden path + edge states
- If Storybook story exists, open it and walk all variants
- Run lint + typecheck
- Compare against Figma screenshot side-by-side

State "tested in browser" only if true; otherwise say "did not browser-test — code only".

## Quick Reference

| Step | Required | Tool / skill |
|------|----------|--------------|
| Clarify goal | always | `superpowers:brainstorming` |
| Discover tokens | always | Glob `tailwind.config.*` / Read `globals.css` |
| Discover components | always | `ls` + Read sibling primitives |
| Fetch Figma | always | `mcp__figma__*` + `figma-use` skill if available |
| Map tokens | always | Translation table (Figma → Tailwind class) |
| Plan | if >1 file | `superpowers:writing-plans` / `claude-mem:make-plan` |
| Execute | always | Edit/Write; subagents for parallel tasks |
| Verify | always | Dev server + `superpowers:verification-before-completion` |

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Tailwind arbitrary values `bg-[#XXXXXX]`, `text-[14px]` | Map to a named token; if no match, ask before extending |
| Building a new `Button` when one exists | Read the existing one; extend variants there |
| Skipping brainstorm phase | Even "obvious" Figma translations hide state coverage, responsiveness, target file. Always clarify. |
| Adding a new brand color silently | Brand palettes are governed; new accents need confirmation |
| Forgetting the CSS variable layer | Tokens defined as `var(--color-*)` also need `--color-*` declared in `:root` / `@theme inline` |
| Inventing breakpoint names | Use only what `theme.screens` declares (`sm`/`md`/`lg`/`xl`) |
| Inventing typography roles | Use only the names in `theme.fontSize`; ask before adding `h5`, `body-xxl`, etc. |
| Mixing class-composition helpers | If repo uses `clsx`, don't import `classnames`; if `cva`, don't roll a switch |
| Adding `'use client'` reflexively | Only when interactivity is needed; read sibling primitives |
| Adding a dep not in `package.json` | Ask first |
| Confusing Tailwind v3 vs v4 | v3 = `tailwind.config.*` (JS). v4 = `@theme` in CSS, no config file. Check both. |

## Red Flags — STOP and Re-clarify

- About to write a hex literal or Tailwind arbitrary value
- About to add a color/size to the token system without asking
- About to create a new file in the UI dir without reading siblings
- "I'll just match it visually" without doing the translation table
- Skipping Phase 1 because "the Figma is obvious"
- Skipping Phase 2 because "I remember this repo"
- About to add a dependency not already in `package.json`
- About to use Tailwind arbitrary value syntax `[...]` for anything other than a one-off positional offset

## Adapting to Specific Repos

Project-specific knowledge belongs in that repo's `CLAUDE.md` (or `AGENTS.md` / `GEMINI.md`), not in this skill. Examples of what to put there:
- Exact color/token tables (anchors, semantic aliases)
- Component-mapping table specialized to the repo's naming
- Repo-specific code-style rules (server-by-default, naming, folder structure)
- Exact verification commands and ports

This skill stays generic across React + Tailwind repos; per-repo specifics live with the repo.
