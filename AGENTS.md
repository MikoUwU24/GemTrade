# Clean-code rules — unconditional

Before editing source code in this repo:

1. Load `.claude/rules/00-index.md` for the rule catalog.
2. Open the topical file(s) matching your change (e.g., `50-react-solid.md` for a React component, `20-functions.md` for backend logic).
3. For refactors or code reviews, invoke the `clean-code` skill via the Skill tool.

Mechanical rules are enforced by `@gemtrade/eslint-config` and fail `pnpm lint`. Per-line `// eslint-disable-next-line <rule> -- <reason>` waivers are allowed only with an inline reason.

# Lessons from earlier sprints — unconditional

Before Task 1 of any plan, read `docs/agent-playbook/lessons.md` and use it as your self-review checklist before handing back. Prompt templates for delegating work: `docs/agent-playbook/antigravity-prompt-template.md`.
