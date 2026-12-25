#!/usr/bin/env bash
# Builds the sound engine and puts it, stripped, next to its drum kit.
# usage: scripts/build-engine.sh [--deps] [--runtime-deps] [--out DIR] [--build DIR] [--jobs N]
#   --deps          first install the packages the build needs (Debian and Ubuntu, asks for root)
#   --runtime-deps  only install what a finished engine needs, then stop
#   --out DIR       where the finished engine goes (default build/engine-dist)
#   --build DIR     work folder of the build (default build/engine)
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
OUT="$ROOT/build/engine-dist" BUILD="$ROOT/build/engine" JOBS="$(nproc)" DEPS=0 RUNTIME=0
while [ $# -gt 0 ]; do
  case "$1" in
    --deps) DEPS=1 ;;
    --runtime-deps) RUNTIME=1 ;;
    --out) OUT="$(realpath -m "$2")"; shift ;;
    --build) BUILD="$(realpath -m "$2")"; shift ;;
    --jobs) JOBS="$2"; shift ;;
    -h | --help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

if [ "$RUNTIME" = 1 ]; then
  as_root apt-get update -qq
  as_root apt-get install -y -qq libjack-jackd2-0 libasound2t64 libfreetype6 libfontconfig1 \
    || as_root apt-get install -y -qq libjack-jackd2-0 libasound2 libfreetype6 libfontconfig1
  exit 0
fi
if [ "$DEPS" = 1 ]; then
  as_root apt-get update -qq
  as_root apt-get install -y -qq build-essential cmake ninja-build pkg-config git \
    libasound2-dev libjack-jackd2-dev libfreetype-dev libfontconfig-dev libx11-dev libxext-dev \
    libxrandr-dev libxinerama-dev libxcursor-dev libxi-dev libxrender-dev libxcomposite-dev
fi

cmake -S "$ROOT/engine" -B "$BUILD" -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build "$BUILD" --target krasibeats-engine -j "$JOBS"
mkdir -p "$OUT"
cp "$BUILD/krasibeats-engine" "$OUT/krasibeats-engine.new"
# Line tables make the file ten times bigger; crashes in a release are read with a local build.
strip --strip-unneeded "$OUT/krasibeats-engine.new"
mv -f "$OUT/krasibeats-engine.new" "$OUT/krasibeats-engine"
rm -rf "$OUT/assets"
cp -r "$ROOT/engine/assets" "$OUT/assets"

# The licences of what is compiled in travel with the binary (the plug-in SDKs, Android and Windows
# parts of JUCE are not compiled).
TE="$ROOT/third_party/tracktion_engine"
{
  (cd "$TE" && find LICENSE.md modules -iname 'LICENSE*' -type f \
    | grep -vE '/(AAX|AU|VST3_SDK|oboe|asio|examples|extras)/|webview-interop' | sort) \
    | while read -r f; do
      printf '%s\nSound engine library: %s\n%s\n\n' "$(printf '=%.0s' {1..88})" "$f" "$(printf '=%.0s' {1..88})"
      cat "$TE/$f"
      printf '\n\n'
    done
} > "$OUT/ENGINE-NOTICES.txt"
echo "Built $OUT/krasibeats-engine ($(du -h "$OUT/krasibeats-engine" | cut -f1))"
