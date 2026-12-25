#!/usr/bin/env bash
# Installs a finished package in a clean container of a Linux distribution, as a stranger would, and
# then uses the installed program (tests/package/smoke.mjs). Nothing of this computer is changed.
# usage: tests/package/try-install.sh <image> <krasibeats_*.deb | krasibeats-*.tar.xz> [folder for pictures]
# e.g.   tests/package/try-install.sh debian:13 release/krasibeats_1.0.0_amd64.deb
# Needs: docker.
set -euo pipefail
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
IMAGE="${1:?which image? e.g. ubuntu:24.04}" FILE="$(realpath "${2:?which package file?}")"
SHOTS="$(realpath -m "${3:-$HERE/../../test-results/package/${IMAGE//[:\/]/-}}")"
mkdir -p "$SHOTS"
chmod 777 "$SHOTS"
# Chromium's sandbox makes its own namespaces, which a container only allows with these rights.
exec docker run --rm --init --cap-add SYS_ADMIN --security-opt seccomp=unconfined \
  --security-opt apparmor=unconfined --shm-size 512m \
  -v "$(dirname "$FILE"):/pkg:ro" -v "$HERE:/smoke:ro" -v "$SHOTS:/shots" \
  "$IMAGE" bash /smoke/inside.sh "/pkg/$(basename "$FILE")"
