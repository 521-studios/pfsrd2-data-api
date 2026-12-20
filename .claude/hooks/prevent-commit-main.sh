#!/bin/bash
# Prevent git commits to main branch in this repo.
#
# A commit in another repo passes even while this repo is on main, but only
# when the command is one of three plain shapes, so the hook can tell where
# the commit lands:
#   git commit ...              (the session cwd)
#   git -C <dir> commit ...
#   cd <dir> && git commit ...
# Anything may follow the commit. Anything else (subshells, pushd, env,
# bash -c, GIT_DIR, quoted paths, a second cd or commit) gets the old check:
# blocked while this checkout is on main.

input=$(cat)
command=$(echo "$input" | jq -r '.tool_input.command // empty')
cwd=$(echo "$input" | jq -r '.cwd // empty')

# Only care about git commit commands
if ! echo "$command" | grep -qE '\bgit\b.*\bcommit\b'; then
  exit 0
fi

# Resolve this repo's root (hook lives at .claude/hooks/ inside the repo)
repo_dir="$(cd "$(dirname "$0")/../.." && pwd)"

# Heredoc bodies and quoted strings are blanked first, so a commit message
# can't change the shape; a quoted path is blanked too, and falls back.
target=$(CMD="$command" CWD="${cwd:-$PWD}" perl -e '
  my $s = $ENV{CMD};
  $s =~ s/<<-?[ \t]*(["\x27]?)(\w+)\1([^\n]*)\n.*?\n[ \t]*\2[ \t]*(?=\n|\z)/<<H$3/gs;
  $s =~ s/\x27[^\x27]*\x27/\x01/g;
  $s =~ s/"(?:\\.|[^"\\])*"/\x01/g;
  my @commits = $s =~ /\bcommit\b/g;
  exit if @commits != 1;
  my $dir = qr{([^\s;&|()<>`\$\\\x01]+)};
  # the rest of the commit segment, then anything after it
  my $args = qr{commit\b[^;&|()`\$\n]*(?:(?:&&|\|\||[;|\n]).*)?\z}s;
  if    ($s =~ /\A\s*git[ \t]+$args/)                               { print $ENV{CWD} }
  elsif ($s =~ /\A\s*git[ \t]+-C[ \t]+${dir}[ \t]+$args/)            { print $1 }
  elsif ($s =~ /\A\s*cd[ \t]+${dir}[ \t]*&&[ \t]*git[ \t]+$args/)   { print $1 }
')
target="${target/#\~/$HOME}"
case "$target" in
  "" | /*) ;;
  *) target="${cwd:-$PWD}/$target" ;;
esac

# Commits in another repo pass. A checkout of this repo (the main one or a
# worktree) is judged by its own branch; a target we can't resolve gets the
# old check: this checkout's branch.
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
