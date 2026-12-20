#!/bin/bash
# Prevent git commits to main branch in this repo.
#
# A commit in another repo passes even while this repo is on main, but only
# when the hook can tell where it lands: the word `commit` appears exactly
# once in the whole command (quotes and backslashes ignored, heredocs and
# messages included), there is no `$`, backtick or eval, and the first line
# starts with one of:
#   git commit ...              (the session cwd)
#   git -C <dir> commit ...
#   cd <dir> && [git add ... && ...] git commit ...
# Anything else, a message that mentions "commit" included, is blocked while
# any checkout of this repo is on main.
#
# Like the original hook, it only looks at commands with `git` before the
# word `commit`; an alias (git ci) or a variable holding "commit" is not
# caught.

input=$(cat)
command=$(echo "$input" | jq -r '.tool_input.command // empty')
cwd=$(echo "$input" | jq -r '.cwd // empty')

# Line continuations joined (with nothing, as bash does), quote characters
# and backslashes deleted: near enough to the words bash will run to find
# `commit` in `com""mit` or `com\<newline>mit`.
joined="${command//\\$'\n'/}"
plain=$(printf '%s' "$joined" | tr -d "\"'\\\\")

# Only care about git commit commands
if ! printf '%s\n' "$plain" | grep -qE '\bgit\b.*\bcommit\b'; then
  exit 0
fi

# Resolve this repo's root (hook lives at .claude/hooks/ inside the repo)
repo_dir="$(cd "$(dirname "$0")/../.." && pwd)"

target=""
if [ "$(printf '%s\n' "$plain" | grep -oE '\bcommit\b' | wc -l)" -eq 1 ] &&
  ! printf '%s\n' "$plain" | grep -qE '[$`]|\beval\b'; then
  first=$(printf '%s\n' "$plain" | head -n 1)
  dir='([^[:space:];&|()<>]+)'
  if printf '%s\n' "$first" | grep -qE '^[[:space:]]*git[[:space:]]+commit\b'; then
    target="${cwd:-$PWD}"
  else
    target=$(printf '%s\n' "$first" | sed -nE \
      -e "s/^[[:space:]]*git[[:space:]]+-C[[:space:]]+$dir[[:space:]]+commit\b.*/\1/p" \
      -e "s/^[[:space:]]*cd[[:space:]]+$dir[[:space:]]*&&[[:space:]]*(git[[:space:]]+add\b[^;&|()<>]*&&[[:space:]]*)*git[[:space:]]+commit\b.*/\1/p")
  fi
fi
target="${target/#\~/$HOME}"
case "$target" in
  "" | /*) ;;
  *) target="${cwd:-$PWD}/$target" ;;
esac

# Commits in another repo pass. A checkout of this repo (the main one or a
# worktree) is judged by its own branch. A target we can't resolve is
# blocked while any checkout of this repo is on main.
common() { git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null; }
check_dirs=("$repo_dir")
target_common=""
[ -n "$target" ] && target_common=$(common "$target")
if [ -n "$target_common" ]; then
  [ "$target_common" != "$(common "$repo_dir")" ] && exit 0
  check_dirs=("$(git -C "$target" rev-parse --show-toplevel)")
else
  while IFS= read -r wt; do
    check_dirs+=("$wt")
  done < <(git -C "$repo_dir" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p')
fi

for check_dir in "${check_dirs[@]}"; do
  branch=$(git -C "$check_dir" branch --show-current 2>/dev/null)
  if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
    echo "BLOCKED: Cannot commit to '$branch' in $check_dir. Create a feature branch first." >&2
    exit 2
  fi
done

exit 0
