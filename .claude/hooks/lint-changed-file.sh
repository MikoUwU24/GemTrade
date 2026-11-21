#!/usr/bin/env bash
# PostToolUse hook: lint the file Claude just edited/wrote.
# Emits PostToolUse JSON with additionalContext when lint fails, so Claude sees issues and can fix them.
#
# Portability: REPO_ROOT comes from $CLAUDE_PROJECT_DIR (set by Claude Code) with a fallback
# derived from this script's own location (script lives at <repo>/.claude/hooks/).

set -u

if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then
  REPO_ROOT="$CLAUDE_PROJECT_DIR"
else
  script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &> /dev/null && pwd)
  REPO_ROOT=$(cd -- "$script_dir/../.." &> /dev/null && pwd)
fi

payload=$(cat)
file=$(printf '%s' "$payload" | jq -r '.tool_response.filePath // .tool_input.file_path // empty')

if [ -z "$file" ]; then
  exit 0
fi

case "$file" in
  *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs) ;;
  *) exit 0 ;;
esac

case "$file" in
  "$REPO_ROOT"/*) ;;
  *) exit 0 ;;
esac

if ! command -v pnpm > /dev/null 2>&1; then
  exit 0
fi

# Find nearest package.json containing the file so ESLint resolves the workspace-local flat config.
pkg_dir=$(dirname -- "$file")
while [ "$pkg_dir" != "$REPO_ROOT" ] && [ "$pkg_dir" != "/" ]; do
  if [ -f "$pkg_dir/eslint.config.mjs" ] || [ -f "$pkg_dir/eslint.config.js" ] || [ -f "$pkg_dir/eslint.config.cjs" ]; then
    break
  fi
  pkg_dir=$(dirname -- "$pkg_dir")
done

if [ ! -f "$pkg_dir/package.json" ] && [ "$pkg_dir" = "/" ]; then
  pkg_dir="$REPO_ROOT"
fi

cd "$pkg_dir" || exit 0

output=$(pnpm exec eslint --max-warnings 0 "$file" 2>&1)
status=$?

if [ "$status" -eq 0 ]; then
  exit 0
fi

ctx=$(printf 'ESLint failed on %s (strict mode: --max-warnings 0). Fix all warnings + errors before continuing.\n\n%s' "$file" "$output")
jq -n --arg c "$ctx" '{hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:$c}}'
exit 0
