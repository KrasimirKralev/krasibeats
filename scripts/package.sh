#!/usr/bin/env bash
# Builds the release files from this checkout: a folder that runs on its own, a tar.xz of it with an
# installer that needs no root, a Debian/Ubuntu package, and their checksums.
# usage: scripts/package.sh [--engine DIR] [--out DIR] [--no-deb]
#   --engine DIR   the finished engine (default build/engine-dist, see scripts/build-engine.sh)
#   --out DIR      where the files go (default release)
# Needs: npm ci done (Electron included), tar, xz-utils, dpkg-deb.
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
ENGINE="$ROOT/build/engine-dist" OUT="$ROOT/release" DEB=1
while [ $# -gt 0 ]; do
  case "$1" in
    --engine) ENGINE="$(realpath "$2")"; shift ;;
    --out) OUT="$(realpath -m "$2")"; shift ;;
    --no-deb) DEB=0 ;;
    -h | --help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done
cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
NAME="krasibeats-$VERSION-linux-x64"
STAGE="$OUT/$NAME"
[ -x "$ENGINE/krasibeats-engine" ] || { echo "No engine in $ENGINE: run scripts/build-engine.sh first" >&2; exit 1; }
[ -x node_modules/electron/dist/electron ] || node node_modules/electron/install.js

rm -rf "$STAGE"
mkdir -p "$STAGE"
npm run --silent screen:build

# The program itself: sources run as they are (Electron's Node strips the types), tests stay out.
tar -cf - --exclude='*.test.ts' --exclude='*.test.cjs' app bin core/src share package.json LICENSE README.md CHANGELOG.md \
  docs scripts/install.sh scripts/uninstall.sh scripts/install-sandbox-profile.sh | tar -xf - -C "$STAGE"
mkdir -p "$STAGE/screen" "$STAGE/engine"
cp -r screen/dist "$STAGE/screen/dist"
cp "$ENGINE/krasibeats-engine" "$STAGE/engine/"
cp -r "$ENGINE/assets" "$STAGE/engine/assets"

# Run-time packages only, exactly as locked.
cp package-lock.json "$STAGE/"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --silent)
rm -f "$STAGE/package-lock.json" "$STAGE/node_modules/.package-lock.json"
rm -rf "$STAGE/node_modules/.bin"

cp -r node_modules/electron/dist "$STAGE/electron"
find "$STAGE/electron/locales" -type f ! -name 'en-US.pak' -delete
node scripts/third-party-notices.mjs --engine "$ENGINE" --out "$STAGE/THIRD-PARTY-NOTICES.txt"
# The first thing somebody looks for in an unpacked folder.
ln -s scripts/install.sh "$STAGE/install.sh"
chmod -R u+w,go+rX "$STAGE"

echo "Packing $NAME.tar.xz"
tar -C "$OUT" --owner=0 --group=0 --sort=name -cf - "$NAME" | xz -T0 -6 > "$OUT/$NAME.tar.xz"

if [ "$DEB" = 1 ]; then
  echo "Packing krasibeats_${VERSION}_amd64.deb"
  scripts/package-deb.sh "$STAGE" "$OUT/krasibeats_${VERSION}_amd64.deb" "$VERSION"
fi
(cd "$OUT" && sha256sum "$NAME.tar.xz" $( [ "$DEB" = 1 ] && echo "krasibeats_${VERSION}_amd64.deb") > SHA256SUMS)
ls -lh "$OUT" | awk 'NR>1 {print $5, $9}'
