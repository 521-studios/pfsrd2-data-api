#!/bin/bash
# Prevent git commits to main branch in this repo.
#
# The commit's directory is the command's `git -C <dir>`, else a leading
# `cd <dir> &&`, else the session cwd. A commit in another repo passes even
# while this repo is on main.

input=$(cat)
command=$(echo "$input" | jq -r '.tool_input.command // empty')
cwd=$(echo "$input" | jq -r '.cwd // empty')

# Only care about git commit commands
if ! echo "$command" | grep -qE '\bgit\b.*\bcommit\b'; then
  exit 0
fi

# Resolve this repo's root (hook lives at .claude/hooks/ inside the repo)
repo_dir="$(cd "$(dirname "$0")/../.." && pwd)"

target=$(echo "$command" | sed -nE 's/.*\bgit[[:space:]]+-C[[:space:]]+("([^"]*)"|'\''([^'\'']*)'\''|([^[:space:]]+)).*/\2\3\4/p' | head -1)
if [ -z "$target" ]; then
  target=$(echo "$command" | sed -nE 's/^[[:space:]]*cd[[:space:]]+("([^"]*)"|'\''([^'\'']*)'\''|([^[:space:]&;]+)).*/\2\3\4/p' | head -1)
fi
target="${target/#\~/$HOME}"
case "$target" in
  "") target="${cwd:-$PWD}" ;;
  /*) ;;
  *) target="${cwd:-$PWD}/$target" ;;
esac

# Commits in another repo pass. A checkout of this repo (the main one or a
# worktree) is judged by its own branch; a target we can't resolve gets the
# old, safe behaviour: this checkout's branch.
common() { git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null; }
check_dir="$repo_dir"
target_common=$(common "$target")
if [ -n "$target_common" ]; then
  [ "$target_common" != "$(common "$repo_dir")" ] && exit 0
  check_dir=$(git -C "$target" rev-parse --show-toplevel)
fi

branch=$(git -C "$check_dir" branch --show-current 2>/dev/null)
if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
  echo "BLOCKED: Cannot commit to '$branch' in $check_dir. Create a feature branch first." >&2
  exit 2
fi

exit 0
