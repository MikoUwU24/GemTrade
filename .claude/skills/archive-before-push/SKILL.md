---
name: archive-before-push
description: Use when about to push a branch, open or merge a PR, or otherwise call a feature done in this repo — any point where finished work is about to leave your machine or land on `dev`. Also when a task had a spec/plan under `docs/superpowers/` that has not yet become an as-built record. Triggers: "push it", "push it up", "let's push", "open the PR", "merge to dev", "it's done", "ship it", "finish this branch".
---

# Archive Before Push (living record)

The archive doc under `docs/superpowers/archive/` is this repo's **living memory**. It is how the *next* task's agent learns what was already built, which decisions are locked, and where the gotchas are — CLAUDE.md points every session at `docs/superpowers/archive/README.md`. If work ships without updating it, that memory goes stale and the next agent re-derives or contradicts decisions that were already made.

**Core rule: no push, PR, or merge of feature work until the archive reflects what actually shipped.** Updating the archive is a step in "getting it pushed," exactly like green CI — not an afterthought.

## The gate — STOP before push

Before you run `git push`, open a PR, or merge to `dev` for feature work, this must be true:

1. The feature's archive doc under `docs/superpowers/archive/` exists and describes **what actually shipped** — folding in every deviation, review fix, and follow-up from this session, not just the original plan.
2. `docs/superpowers/archive/README.md` has an inventory row and a cross-reference bullet for it (updated, if the doc already existed).
3. `docs/traceability.md` is updated for every `F-xx` / `BR-xx` this work touched: status (✅/🟡/⬜), archive doc, enforcing file, tests (grep-verified paths), notes for partial ones, and its "Cập nhật lần cuối" header.
4. The archive doc cites the `F-xx` / `BR-xx` / `Px.y` ids it implements (see `docs/README.md` for ID conventions).
5. The `docs/srs/` file of **every module touched** (see `docs/srs/README.md`: data plane, realtime, API and contracts, accounts and watchlists, web, overview) matches the code at HEAD: routes, keys, thresholds, env vars, tables. The SRS is current state only; the archive keeps the why and the history.
6. The archive, srs and traceability changes are committed together (their own `docs:` commit — see chunked-commits if installed).

If any is false, do the archive update **first**, then push.

**Violating the letter of this rule is violating its spirit.** "It's already committed" / "it's a tiny change" / "the plan doc covers it" are not exits — see the table below.

## When this applies (and when not)

Applies to **feature / fix / refactor work** heading for `dev`: a branch you're pushing to open or update a PR, or merging.

Does **not** apply to: pushing a pure `docs:`/`chore:` branch, a WIP push to back up an unfinished branch you explicitly call unfinished, or a one-line ad-hoc change with no spec/plan and no design decision worth remembering. When unsure, it applies — a stale archive costs the next agent far more than two minutes now.

## What the archive doc IS (the shape to write)

One `.md` per feature-domain, merging the spec + plan(s) into a single refined as-built doc. Match the existing files in the folder. In order:

- **Title** — `# <Feature> (merged spec + plan)`.
- **Status** line — actual state: `Shipped <date> (<commit/PR>)`, `In progress on <branch>`, `Designed (not shipped)`, or `Reference`. Plus a "verify against `<paths>` before relying on it" pointer.
- **Drift since first write** (if amending an existing doc) — dated bullets for anything that changed after the doc was first written.
- **Source files merged** — the dated spec/plan filenames this doc absorbed.
- **Scope**, **Goal**, **Decisions locked** (table), **Architecture / file map**, **Key gotchas**.

Describe **intent and decisions**, not a file listing — the diff already lists files. No per-task checkboxes.

The dated spec (`docs/superpowers/specs/`) and plan (`docs/superpowers/plans/`) are **consolidated into** the archive doc. Do not commit them — the archive is the single kept record. Leave them uncommitted or delete them. (The baseline instinct is to treat those plan files as "cruft" and ignore them — they are the *source material* for the archive, not cruft.)

## traceability.md — the matrix update

`docs/traceability.md` is the one place that says which F/BR are done, where they are enforced and which test proves them. For each id the work touched, set status, archive doc, file and test paths (never guess: write "—" and a note if no enforcing code or test exists), and move anything left undone to its "Chưa có / còn treo" section. If an `AT-Sx-xx` row in `docs/sprint-plan.md` changed state, update its status and evidence too.

## README.md — the two required updates

`docs/superpowers/archive/README.md` is the index the next agent reads first. Every archive add/change updates **both**:

1. **Inventory table** — one row: `[`file.md`](file.md)` | one-paragraph "Covers" summary | `Status`.
2. **Cross-references** — a bullet naming how this doc relates to the others it builds on, supersedes, or amends (`builds on`, `supersedes`, `amends`, `consumes`).

If the work revises an existing doc's domain, update that doc's Status/Drift and its cross-ref bullet too.

## Rationalization table

| Excuse | Reality |
|--------|---------|
| "It's already committed / already pushed, nothing to do" | Push readiness ≠ git state. The archive is part of the deliverable; committed code with a stale archive is unfinished. |
| "The spec/plan docs cover it" | Those are dated, checkbox-level, and about to be deleted. The next agent reads `archive/`, not `plans/`. Consolidate them. |
| "The plan files are cruft / out of scope" | They are the source material for the archive doc. Fold them in, then drop them. |
| "It's a small change, not worth a doc" | Small shipped changes still amend an existing doc's Status/Drift. If truly decision-free and specless, see "when not". |
| "I'll archive it after the PR merges" | After merge it's forgotten and the plan file is gone. The archive is a pre-push gate, not cleanup. |
| "CI is green and it's approved, so it's ready" | Green + approved + **archive updated** = ready. Two of three is not ready. |

## Red flags — STOP and update the archive

- About to `git push` / `gh pr create` / merge, and you have not touched `docs/superpowers/archive/`, the matching `docs/srs/` file or `docs/traceability.md`.
- Calling a feature "done" while a matching `docs/superpowers/plans/*.md` or `specs/*.md` is still uncommitted and unmerged into an archive doc.
- Listing pre-push steps and the archive is not one of them.
- Thinking of the plan/spec files as "cruft" or "out of scope."

**All of these mean: update the archive doc + README first, commit as a `docs:` chunk, then push.**

## Quick reference

1. Feature done → identify the archive doc (new `docs/superpowers/archive/<domain>.md`, or the existing one to amend).
2. Merge spec + plan into it, reflecting what shipped. Set Status + verify-pointer + Drift.
3. Update `README.md`: inventory row + cross-ref bullet.
3a. Update the `docs/srs/` file of every module touched (current state only, grep-verified against code; add the SRS link to the touched rows of `docs/traceability.md`).
3b. Update `docs/traceability.md` (status, archive doc, tests of the F/BR ids touched; header date); make sure the archive doc cites those F/BR/P ids.
4. Delete/leave the dated spec + plan (consolidated, not committed).
5. Commit archive + README + srs + traceability as their own `docs:` commit.
6. **Then** push / open PR / merge.
