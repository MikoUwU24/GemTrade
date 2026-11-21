# Error Handling

- **Never swallow errors silently** — empty `catch {}` blocks are forbidden (ESLint `no-empty` with `allowEmptyCatch: false`). At minimum, log + rethrow or convert to a typed result.
- **Catch at the boundary, not in the middle** — server actions, route handlers, top-level event handlers. Library code propagates; UI converts to user-facing messages.
- **Distinguish expected from unexpected** — expected outcomes (validation failed, item not in stock) return a typed result; unexpected outcomes (DB down, parse failure on internal data) throw.
- **Never `catch (e) { throw new Error(e.message) }`** — you lose the stack. Use `throw new MyError("context", { cause: e })`.
- **Promise rejections must be handled or returned** — `promise/catch-or-return` enforces this. `void someAsync()` is acceptable only with a clear `// fire-and-forget` reason.
- **Validate at system boundaries (HTTP, DB, user input), trust internal callers** — don't sprinkle defensive null checks through internal code. Types should make the impossible unrepresentable.
- **Error messages tell the operator what happened and what to do** — counter: `throw new Error("error")`, `throw new Error("invalid")`.
