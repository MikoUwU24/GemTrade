# Comments

- **Comment WHY, not WHAT** — code says what; a comment exists only when the why is non-obvious — counter: `// increment counter\ncounter++`.
- **No commented-out code** — delete it. Git remembers — counter: leaving an `// old impl: ...` block "in case we need it".
- **No journal comments** — no `// 2025-04-12 fixed by alice`. That's what `git blame` is for.
- **No section-divider comments** — no `// ============ HELPERS ============`. If a file needs visual structure that badly, it's two files.
- **No "added for issue #123"** — issue refs go in the PR description; commits link them. Comments rot.
- **Document constraints, invariants, surprising decisions** — `// Payment provider caps webhook retries at 3, so we must idempotent-key this` is a good comment.
- **TSDoc on exported APIs is fine when it adds info beyond the signature** — types already cover what; doc the why.
