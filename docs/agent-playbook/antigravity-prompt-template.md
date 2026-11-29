# Mẫu prompt giao việc cho Antigravity

Hai mẫu: **(1) thực hiện một plan sprint**, **(2) dọn dẹp/sửa theo review**. Thay các chỗ `{…}`, xóa phần không dùng, rồi dán nguyên khối vào Antigravity (mở tại thư mục worktree).

## Chuẩn bị trước khi giao (người dùng tự làm)

1. Tạo worktree từ `main` mới nhất: `git fetch origin && git worktree add .worktrees/{slug} -b {branch} origin/main`.
2. Tắt mọi tiến trình GemTrade đang chạy (api, worker, web, processor) để không đụng cổng và pub/sub của test.
3. Thêm secret cần cho task (nếu plan yêu cầu) vào `infra/.env` bằng lệnh không in ra màn hình.
4. Skill: copy `superpowers` (bản chính thức) và các skill của repo (`.claude/skills/clean-code`, `.claude/skills/archive-before-push`) vào thư mục skill toàn cục của Antigravity (`~/.gemini/antigravity/skills` hoặc `~/.gemini/config/skills` tùy phiên bản).

## Mẫu 1: thực hiện plan sprint

```text
You are implementing {SPRINT_NAME} of GemTrade ({ONE_LINE_SCOPE}).

WORKSPACE
- Work ONLY in {WORKTREE_ABS_PATH} (branch {BRANCH}, created from origin/main). Do not create another branch or worktree.
- The plan (gitignored, read it from this absolute path): {PLAN_ABS_PATH}
  It is the single source of requirements. Its "Rulings" are confirmed by the user: do not re-open them.

BEFORE TASK 1, READ IN THIS ORDER
1. The plan's header, "For Antigravity" block, Rulings, Global Constraints and Review Focus.
2. docs/agent-playbook/lessons.md — the lessons checklist from earlier sprints. Every item is a defect that already happened here; apply it to every task and use it as your self-review checklist.
3. AGENTS.md, CLAUDE.md, README.md, .claude/rules/*.md, docs/srs/README.md and the srs files for the modules you touch.
4. The skill `using-superpowers` and its references/antigravity-tools.md, then `subagent-driven-development`.

HOW TO WORK (mandatory)
- Use subagent-driven-development: for EVERY task, an implementer subagent writes the code, then a SEPARATE reviewer subagent (fresh context, not the implementer) checks spec compliance and quality against the plan task and docs/agent-playbook/lessons.md. Fix every Critical/Important finding before the next task. Only if invoke_subagent is unavailable, fall back to executing-plans and say so in the ledger and final message.
- Track every plan task in a task artifact; keep the ledger at .superpowers/sdd/{slug}/progress.md (gitignored): one line per finished task (commit range, test command and result) and every decision as "Ruling: <what> — <why> — <cost if wrong>". After an interruption, resume from the ledger and `git log`; never redo finished tasks.
- TDD for every task. For every important test, PROVE it can fail: break the code (or remove the mechanism under test) temporarily, see the test go RED for the right reason, restore, and record the RED evidence in the ledger or commit message.
- Every new quality gate or CI check must be proven to fail on a deliberate violation (not committed) before you trust its green result.
- Tests use data the way users enter it (vi-VN number format, VN time) and assert exactly what their names claim. No fixed sleeps: poll (waitUntil, ≤ 10 s); wait for PUBSUB NUMSUB before publishing.
- Commits: one or more per task, conventional messages citing F/BR/P ids, explicit paths only.
- Cut order if time runs short: {CUT_ORDER}. Record any cut in the ledger.

HARD RULES (any violation = stop)
- Never push, never open a PR, never merge. Local commits only.
- Never read, print, copy or commit infra/.env or any secret. {SECRETS_NOTE}
- Docker compose project `infra` (ports 5432/6379) belongs to another system — never stop, start, down or up it. GemTrade is compose project `gemtrade` (Postgres 5433, Valkey 6380). Port 5173 belongs to an unrelated project.
- Only stop processes you started. Before test runs, check for stray GemTrade api/worker/processor processes (they share Valkey pub/sub with the tests) and report them instead of killing them.
- `pnpm db:migrate` rewrites db/schema.sql with TimescaleDB chunk noise: revert it; regenerate only from a freshly migrated empty DB.
- TS DB suites: `--workspace-concurrency=1`; each suite on its own Valkey db (api 15, worker 14, P3.8 12, E2E 13). CI never calls external APIs; live tests stay marked `live`.
- Never use `git stash`, never `git add -A` / `git add .`.
- New dependencies: permissive licenses only (MIT/Apache-2.0/BSD/ISC); no closed-source packages, no extra package indexes, nothing that runs alongside secrets without the user's approval.

STOP AND ASK THE USER ONLY WHEN
- an action is irreversible or destructive (dropping dev data, deleting files you did not create);
- a security-sensitive finding: a secret in git history, a GPL/AGPL/SSPL/Commons-Clause production dependency, a vulnerability with no fixed version, a third-party package that would see secrets;
- {EXTRA_STOP_CONDITIONS}
- the plan is so broken that every path forward is a guess.
Everything else: decide from the plan and the specs (docs/business-spec.md, docs/technical-design.md, docs/architecture.md), record a Ruling, continue.

FINISH
- Do the plan's last task fully (as-built docs: docs/srs, docs/traceability.md, docs/sprint-plan.md AT table, archive doc + README per archive-before-push). AT rows are ✅ only with evidence that ran; otherwise 🟡 with the reason (local-only E2E, skipped live check, unproven gate).
- Run a final whole-branch review with a fresh reviewer subagent against the plan and docs/agent-playbook/lessons.md; fix Critical/Important findings; list Minor ones.
- Full verification: lint, type-check, unit tests, build, contracts:check, db:codegen:check, every TS test:db sequentially, data pytest (non-live, then db/redis), web E2E, all quality gates.
- Final message in Vietnamese: commits per task, final test counts per suite, every Ruling with its cost if wrong, every cut or deviation, every check that was skipped and why, Minor findings left, and what the user must do next. Do not push.
```

## Mẫu 2: dọn dẹp / sửa theo review

```text
You are finishing review follow-ups on GemTrade branch {BRANCH}.

WORKSPACE
- Work ONLY in {WORKTREE_ABS_PATH} (branch {BRANCH}). Do not create another branch or worktree.
- Review files with file:line evidence (gitignored, read by absolute path):
{REVIEW_FILES}
  Findings already fixed are listed in each file's "## Fixes" section — do not redo them.

READ FIRST
- docs/agent-playbook/lessons.md (apply every item; it is also your self-review checklist).
- AGENTS.md, CLAUDE.md, .claude/rules/*.md, and the srs files of the modules you touch.

SCOPE
{SCOPE_ITEMS}
Out of scope: {OUT_OF_SCOPE}

HOW TO WORK
- TDD per item: failing test for the right reason, fix, green. For behaviour changes, record the RED evidence in the commit message.
- One commit per item or per small group, conventional messages citing the finding ids (e.g. "review M13"), explicit paths only.
- If an item turns out to be wrong or not worth fixing, do not fix it: record "Ruling: <finding> — <why it stands> — <cost if wrong>" in the review file's "## Fixes" section.
- Same HARD RULES and STOP conditions as the sprint template (docs/agent-playbook/antigravity-prompt-template.md, Mẫu 1).

FINISH
- Update docs (srs, archive, traceability) for any behaviour change.
- Full verification as in Mẫu 1; all green, or explain each red with evidence.
- Append to each review file's "## Fixes" section: finding id, commit, test RED → GREEN.
- Final message in Vietnamese: commits, test counts per suite, items fixed, items ruled out with reasons, anything left. Do not push.
```
