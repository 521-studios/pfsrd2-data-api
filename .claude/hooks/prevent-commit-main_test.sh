#!/bin/bash
# Self-check for prevent-commit-main.sh: bash .claude/hooks/prevent-commit-main_test.sh
set -u
hook="$(cd "$(dirname "$0")" && pwd)/prevent-commit-main.sh"
tmp=$(mktemp -d)
trap 'rm -rf "${tmp:?}"' EXIT

mkrepo() {
  git init -q -b main "$1"
  git -C "$1" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
}
mkrepo "$tmp/repo"
mkrepo "$tmp/other"
mkdir -p "$tmp/repo/.claude/hooks"
cp "$hook" "$tmp/repo/.claude/hooks/"
git -C "$tmp/repo" worktree add -q -b wt-branch "$tmp/wt"

fail=0
expect() { # want_exit cwd command
  local got
  jq -n --arg c "$3" --arg d "$2" '{tool_input: {command: $c}, cwd: $d}' |
    bash "$tmp/repo/.claude/hooks/prevent-commit-main.sh" 2>/dev/null
  got=$?
  if [ "$got" != "$1" ]; then
    echo "FAIL: cwd=$2 cmd=$3: exit $got, want $1"
    fail=1
  fi
}

# repo on main
expect 2 "$tmp/repo" "git commit -m x"
expect 0 "$tmp/repo" "git -C $tmp/other commit -m x"
expect 0 "$tmp/repo" "git -C \"$tmp/other\" commit -m x"
expect 0 "$tmp/repo" "cd $tmp/other && git commit -m x"
expect 0 "$tmp/other" "git commit -m x"
expect 0 "$tmp/repo" "git -C $tmp/wt commit -m x"   # worktree on its own branch
expect 2 "$tmp/repo" "git -C $tmp/nowhere commit -m x" # unresolvable: this checkout's branch
expect 0 "$tmp/repo" "git status"
# repo on a feature branch, worktree on main
git -C "$tmp/wt" switch -q --detach
git -C "$tmp/repo" switch -q -c feature
git -C "$tmp/wt" switch -q main
expect 0 "$tmp/repo" "git commit -m x"
expect 2 "$tmp/repo" "git -C $tmp/wt commit -m x"
expect 2 "$tmp/wt" "git commit -m x"

[ "$fail" = 0 ] && echo "all hook checks passed"
exit "$fail"
