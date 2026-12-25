#!/usr/bin/env bash
# Writes internal/jsengine/engine.js from a 521-engine checkout. The checkout must be clean and at a commit
# that is on origin/main; that commit goes on the file's first line, where jsengine.Commit reads it.
#
#   scripts/vendor-engine.sh [521-engine checkout, default ../../521-engine]
set -euo pipefail
src=$(cd "${1:-$(dirname "$0")/../../../521-engine}" && pwd)
cd "$(dirname "$0")/.."
commit=$(git -C "$src" rev-parse HEAD)
[[ -z $(git -C "$src" status --porcelain) ]] || { echo "$src has uncommitted changes" >&2; exit 1; }
git -C "$src" fetch -q origin main
git -C "$src" merge-base --is-ancestor "$commit" origin/main || { echo "$commit is not on origin/main" >&2; exit 1; }
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
echo "// 521-engine commit $commit" >"$tmp"
(cd "$src/goja" && go run . bundle ..) >>"$tmp"
cat "$tmp" >internal/jsengine/engine.js
echo "vendored 521-engine $commit"
