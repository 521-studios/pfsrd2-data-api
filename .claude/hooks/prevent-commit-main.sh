#!/bin/bash
# Prevent git commits to main branch in this repo.
#
# The commit's directory is its own `git -C <dir> commit`, else a leading
# `cd <dir> &&`, else the session cwd. A commit in another repo passes even
# while this repo is on main; anything ambiguous gets the old check.

input=$(cat)
command=$(echo "$input" | jq -r '.tool_input.command // empty')
cwd=$(echo "$input" | jq -r '.cwd // empty')

# Only care about git commit commands
if ! echo "$command" | grep -qE '\bgit\b.*\bcommit\b'; then
  exit 0
fi

# Resolve this repo's root (hook lives at .claude/hooks/ inside the repo)
repo_dir="$(cd "$(dirname "$0")/../.." && pwd)"

# Trust a directory only when it plainly belongs to the command's one commit;
# anything else (several commits, cds or -C's, a cd that isn't first, bash -c)
# leaves target empty, which falls back to the old check.
path_re='("([^"]*)"|'\''([^'\'']*)'\''|([^[:space:]&;|]+))'
count() { echo "$command" | grep -oE "$1" | wc -l; }
target=""
if [ "$(count '\bcommit\b')" = 1 ]; then
  ncd=$(count '(^|[;&|[:space:]])cd[[:space:]]')
  nC=$(count '\bgit[[:space:]]+-C[[:space:]]')
  if [ "$nC" = 1 ] && [ "$ncd" = 0 ]; then
    # only as the commit's own `git -C <dir> commit`, starting a segment
    target=$(echo "$command" | sed -nE "s/^(.*[;&|][[:space:]]*)?git[[:space:]]+-C[[:space:]]+$path_re[[:space:]]+commit\b.*/\3\4\5/p")
  elif [ "$nC" = 0 ] && [ "$ncd" = 1 ]; then
    target=$(echo "$command" | sed -nE "s/^[[:space:]]*cd[[:space:]]+$path_re[[:space:]]*(&&|;).*/\2\3\4/p")
  elif [ "$nC" = 0 ] && [ "$ncd" = 0 ]; then
    target="${cwd:-$PWD}"
  fi
fi
target="${target/#\~/$HOME}"
case "$target" in
  "" | /*) ;;
  *) target="${cwd:-$PWD}/$target" ;;
esac

# Commits in another repo pass. A checkout of this repo (the main one or a
# worktree) is judged by its own branch; a target we can't resolve gets the
# old, safe behaviour: this checkout's branch.
common() { git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null; }
check_dir="$repo_dir"
target_common=""
[ -n "$target" ] && target_common=$(common "$target")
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
