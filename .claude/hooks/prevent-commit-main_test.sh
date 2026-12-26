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
expect 0 "$tmp/repo" "git -C '$tmp/other' commit -m x"
expect 0 "$tmp/repo" "cd ../other && git commit -m x"         # relative to cwd
expect 0 "$tmp" "git -C other commit -m x"
HOME="$tmp" expect 0 "$tmp/repo" "git -C ~/other commit -m x"
expect 2 "$tmp/repo" "git -C $tmp/nowhere commit -m x" # unresolvable: this checkout's branch
expect 0 "$tmp/repo" "git status"
# A -C or cd that isn't the commit's own must not let a commit through.
expect 2 "$tmp/repo" "git -C $tmp/other status && git commit -m x"
expect 2 "$tmp/repo" "git -C $tmp/other log | head; git commit -m x"
expect 2 "$tmp/other" "git -C $tmp/repo commit -m x && git -C $tmp/other status"
expect 2 "$tmp/repo" "cd $tmp/other; cd -; git commit -m x"
expect 2 "$tmp/repo" "cd $tmp/other && cd $tmp/repo && git commit -m x"
expect 2 "$tmp/other" "cd $tmp/other && git status; cd $tmp/repo; git commit -m x"
# ... nor may a git add step carry a second cd.
expect 2 "$tmp/other" "cd $tmp/other && git add a && cd $tmp/repo && git commit -m x"
expect 2 "$tmp/other" "cd $tmp/other && git add a; cd $tmp/repo && git commit -m x"
expect 2 "$tmp/other" "cd $tmp/other && git add a || cd $tmp/repo && git commit -m x"
expect 2 "$tmp/repo" "git -C $tmp/other commit -m x && git commit -m y"
expect 2 "$tmp/repo" "git commit -m 'see: git -C $tmp/other commit'"
expect 2 "$tmp/repo" "bash -c 'cd $tmp/other && git commit -m x'"
expect 2 "$tmp/other" "(cd $tmp/repo; git commit -m x)"
expect 2 "$tmp/other" "pushd $tmp/repo && git commit -m x"
expect 2 "$tmp/other" "env -C $tmp/repo git commit -m x"
expect 2 "$tmp/other" "bash -c 'cd $tmp/repo && git commit -m x'"
expect 2 "$tmp/other" "GIT_DIR=$tmp/repo/.git git commit -m x"
expect 2 "$tmp/other" "git --git-dir=$tmp/repo/.git --work-tree=$tmp/repo commit -m x"
expect 2 "$tmp/other" "cd $tmp/repo && git -C . commit -m x"
expect 2 "$tmp/repo" "cd $tmp/other && git -C $tmp/repo commit -m x"
expect 2 "$tmp/repo" "cd $tmp/nowhere || git commit -m x"
expect 2 "$tmp/repo" "cd $tmp/nowhere; git commit -m x"
expect 2 "$tmp/other" "cd $tmp/repo
git commit -m x"                                                 # only the first line counts
# A commit hidden by quoting, escaping, a heredoc, eval or a variable
# still counts, so a second commit can't slip through.
expect 2 "$tmp/other" "git -C $tmp/other commit -m x && git -C $tmp/repo \"commit\" -m y"
expect 2 "$tmp/other" "git -C $tmp/other commit -m x && git -C $tmp/repo com\\mit -m y"
expect 2 "$tmp/other" "git -C $tmp/other commit -m x && cd $tmp/repo && git 'commit' -m y"
expect 2 "$tmp/repo" "git -C $tmp/other commit -m \"don't\" && git -C $tmp/repo commit -m 'x'"
expect 2 "$tmp/repo" "git -C $tmp/other commit -m 'a <<X'
git commit -m b
X"
expect 2 "$tmp/other" "git -C $tmp/other commit -m x && eval \"git -C $tmp/repo comm\"\"it\""
expect 2 "$tmp/other" "git -C $tmp/other commit -m x && bash <<'S'
git -C $tmp/repo commit -m y
S"
expect 2 "$tmp/other" "git -C $tmp/other commit -m x && C=it && git -C $tmp/repo comm\$C -m y"
expect 2 "$tmp/repo" "git -C $tmp/other commit -m x && git -C $tmp/repo comm\`echo it\` -m y"
expect 2 "$tmp/repo" "git \\
commit -m x"                                                     # line continuation
expect 2 "$tmp/repo" "git com\"\"mit -m x"
expect 2 "$tmp/other" "git -C $tmp/other commit -m x && git -C $tmp/repo com\\
mit -m y"                                                        # bash joins com+mit
expect 2 "$tmp/wt" "(git commit -m x)"   # unreadable, and this checkout is on main
# A cd that doesn't run before the commit (background, pipe) is no cd.
expect 2 "$tmp/repo" "cd $tmp/other & git commit -m x"
expect 2 "$tmp/repo" "cd $tmp/other | git commit -m x"
# Conservative on purpose: a message that mentions commit, or has a \$,
# gets the old check even when the commit is in another repo.
expect 2 "$tmp/repo" "cd $tmp/other && git commit -m 'commit tidy'"
expect 2 "$tmp/repo" "cd $tmp/other && git commit -m 'costs \$5'"
# Anything else in a message, or after the commit, is fine, and so are
# git add steps between the cd and the commit.
expect 0 "$tmp/repo" "cd $tmp/other && git commit -m 'fix(x): cd $tmp/repo; git status' && git push"
expect 0 "$tmp/repo" "cd $tmp/other && git add a b && git add -f c && git commit -m x"
expect 0 "$tmp/repo" "cd $tmp/other && git add a && git commit -q -F - <<'MSG'
fix(x): y
MSG"
heredoc_msg="git -C $tmp/other commit -F - <<'MSG'
fix(x): a change; (cd elsewhere) and so on, don't worry

body
MSG
git -C $tmp/other log --oneline -1"
expect 0 "$tmp/repo" "$heredoc_msg"
expect 2 "$tmp/repo" "git commit -F - <<'MSG'
cd $tmp/other && git -C $tmp/other commit
MSG"
# master counts as main
git -C "$tmp/repo" branch -m main master
expect 2 "$tmp/repo" "git commit -m x"
git -C "$tmp/repo" branch -m master main
# repo on a feature branch, worktree on main
git -C "$tmp/wt" switch -q --detach
git -C "$tmp/repo" switch -q -c feature
git -C "$tmp/wt" switch -q main
expect 0 "$tmp/repo" "git commit -m x"
expect 2 "$tmp/repo" "git -C $tmp/wt commit -m x"
expect 2 "$tmp/wt" "git commit -m x"
expect 2 "$tmp/repo" "cd $tmp/wt && git add . && git commit -m x"
# Commands the hook can't read are blocked while any checkout is on main.
expect 2 "$tmp/wt" "(git commit -m x)"
expect 2 "$tmp/wt" "{ git commit -m x; }"
expect 2 "$tmp/other" "(git commit -m x)"
expect 2 "$tmp/repo" "git -C $tmp/wt commit -m 'commit hook'"
# ... and pass once none is.
git -C "$tmp/wt" switch -q -c wt-feature
expect 0 "$tmp/other" "(git commit -m x)"
expect 0 "$tmp/repo" "git -C $tmp/wt commit -m 'commit hook'"

[ "$fail" = 0 ] && echo "all hook checks passed"
exit "$fail"
