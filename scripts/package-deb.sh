#!/usr/bin/env bash
# Turns the packaged folder into a Debian/Ubuntu package that installs to /opt/krasibeats.
# usage: scripts/package-deb.sh <packaged folder> <out.deb> <version>   (called by scripts/package.sh)
set -euo pipefail
STAGE="$(realpath "$1")" DEB="$(realpath -m "$2")" VERSION="$3"
PKG="$(mktemp -d "$(dirname "$DEB")/.deb.XXXXXX")"
trap 'rm -rf "$PKG"' EXIT
chmod 755 "$PKG"
PREFIX=/opt/krasibeats
mkdir -p "$PKG$PREFIX" "$PKG/usr/bin" "$PKG/usr/lib/systemd/user" "$PKG/usr/share/applications" \
  "$PKG/usr/share/icons/hicolor/scalable/apps" "$PKG/usr/share/icons/hicolor/256x256/apps" \
  "$PKG/usr/share/doc/krasibeats" "$PKG/DEBIAN"
cp -r "$STAGE/." "$PKG$PREFIX/"
# apt owns this copy: the no-root installer has no place in it.
rm -f "$PKG$PREFIX/scripts/install.sh" "$PKG$PREFIX/scripts/uninstall.sh" "$PKG$PREFIX/scripts/install-sandbox-profile.sh"
rmdir "$PKG$PREFIX/scripts" 2>/dev/null || true
ln -s "$PREFIX/bin/krasibeats" "$PKG/usr/bin/krasibeats"
for unit in krasibeats-core krasibeats-engine; do
  sed "s|@ROOT@|$PREFIX|g" "$STAGE/share/units/$unit.service.in" > "$PKG/usr/lib/systemd/user/$unit.service"
done
sed "s|@ROOT@|$PREFIX|g" "$STAGE/share/krasibeats-app.desktop.in" > "$PKG/usr/share/applications/krasibeats-app.desktop"
cp "$STAGE/app/icon.svg" "$PKG/usr/share/icons/hicolor/scalable/apps/krasibeats-app.svg"
cp "$STAGE/app/icon.png" "$PKG/usr/share/icons/hicolor/256x256/apps/krasibeats-app.png"
cp "$STAGE/LICENSE" "$PKG/usr/share/doc/krasibeats/copyright"
SIZE="$(du -sk "$PKG" | cut -f1)"
cat > "$PKG/DEBIAN/control" <<CONTROL
Package: krasibeats
Version: $VERSION
Section: sound
Priority: optional
Architecture: amd64
Installed-Size: $SIZE
Maintainer: Krasimir Kralev <263465593+KrasimirKralev@users.noreply.github.com>
Homepage: https://github.com/KrasimirKralev/krasibeats
Depends: pipewire, pipewire-jack, wireplumber, ffmpeg, libc6 (>= 2.38), libstdc++6, libatomic1, libasound2t64 | libasound2, libfreetype6, libfontconfig1, libgtk-3-0t64 | libgtk-3-0, libnss3, libgbm1, libxss1, libxtst6, libnotify4, libatspi2.0-0t64 | libatspi2.0-0, xdg-utils
Recommends: rtkit
Description: Music studio for Linux that an AI agent can drive too
 Record guitar and vocals with takes, edit clips, mix with effects, program a sampled
 drum kit, let the program write drums and bass to your playing, and export MP3, WAV or
 stems. Every edit is a command, so scripts and AI agents can do what the window does,
 with undo.
CONTROL
# Chromium's own sandbox helper needs root's setuid bit where user namespaces are restricted.
cat > "$PKG/DEBIAN/postinst" <<'POSTINST'
#!/bin/sh
set -e
if [ "$1" = configure ]; then
  chown root:root /opt/krasibeats/electron/chrome-sandbox
  chmod 4755 /opt/krasibeats/electron/chrome-sandbox
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q || true; fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q /usr/share/icons/hicolor || true; fi
fi
POSTINST
chmod 755 "$PKG/DEBIAN/postinst"
dpkg-deb --root-owner-group -Zxz --build "$PKG" "$DEB" >/dev/null
