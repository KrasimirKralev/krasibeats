#!/usr/bin/env bash
# Downloads the two libraries the engine is built on (Tracktion Engine and JUCE) at the exact commits
# it is tested with, and applies engine/patches. Needs git and about 250 MB. CMake runs it by itself,
# and it does nothing when the right sources are there.
# usage: engine/fetch-sources.sh [target dir]   (default: third_party/tracktion_engine)
#
# Not a git submodule on purpose: Tracktion's own JUCE submodule points at an SSH address, which
# fails for everyone without a GitHub key.
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
DIR="${1:-$ROOT/third_party/tracktion_engine}"
TRACKTION_URL=https://github.com/Tracktion/tracktion_engine.git
TRACKTION_COMMIT=a0d03c5d7f2c6c24c7c25f6e8ead39e7cccf2d99
JUCE_URL=https://github.com/juce-framework/JUCE.git
JUCE_COMMIT=7ff644f65d7daa1428c34b9738ebb5c449dc9172
# The tree git must see once the patches are in: anything else is not the engine we tested.
PATCHED_TREE=f76b86b24f3a94b9d9239d342eb4c757b305f2a7

fetch() { # url commit dir
  rm -rf "$3"
  mkdir -p "$3"
  git -C "$3" init -q
  git -C "$3" remote add origin "$1"
  git -C "$3" fetch -q --depth 1 origin "$2"
  git -C "$3" -c advice.detachedHead=false checkout -q FETCH_HEAD
}

if [ -e "$DIR/.krasibeats-ready" ] && [ "$(cat "$DIR/.krasibeats-ready")" = "$PATCHED_TREE $JUCE_COMMIT" ]; then
  echo "Engine sources are ready in $DIR"
  exit 0
fi

# Built beside the target and moved in at the end, so a broken download never looks finished.
NEW="$DIR.new"
echo "Downloading Tracktion Engine ${TRACKTION_COMMIT:0:7}"
fetch "$TRACKTION_URL" "$TRACKTION_COMMIT" "$NEW"
for patch in "$ROOT"/engine/patches/*.patch; do
  git -C "$NEW" apply --index "$patch"
done
tree=$(git -C "$NEW" write-tree)
[ "$tree" = "$PATCHED_TREE" ] || { echo "The patched sources are not the tested ones ($tree)" >&2; exit 1; }
echo "Downloading JUCE ${JUCE_COMMIT:0:7}"
fetch "$JUCE_URL" "$JUCE_COMMIT" "$NEW/modules/juce"
echo "$PATCHED_TREE $JUCE_COMMIT" > "$NEW/.krasibeats-ready"
rm -rf "$DIR"
mv "$NEW" "$DIR"
echo "Engine sources are ready in $DIR"
