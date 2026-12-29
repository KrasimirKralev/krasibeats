#!/usr/bin/env bash
# Runs inside the container of try-install.sh, as root: installs the package the way the user guide
# says, then hands over to an ordinary user who uses the program.
set -euo pipefail
FILE="$1"
. /etc/os-release
echo "== $PRETTY_NAME, $(basename "$FILE")"

# xvfb and dbus are for the test only: a screen and a session where there is none.
case "$ID" in
  ubuntu | debian)
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    case "$FILE" in
      *.deb) apt-get install -y -qq "$FILE" >/dev/null ;;
      *) apt-get install -y -qq xz-utils ffmpeg pipewire pipewire-jack wireplumber libgtk-3-0 libnss3 \
        libgbm1 libxss1 libasound2t64 libatomic1 libfontconfig1 >/dev/null ;;
    esac
    apt-get install -y -qq xvfb xauth fonts-dejavu-core >/dev/null
    ;;
  fedora)
    dnf install -y -q xz ffmpeg-free pipewire pipewire-jack-audio-connection-kit wireplumber gtk3 nss \
      mesa-libgbm libXScrnSaver alsa-lib libatomic fontconfig >/dev/null
    dnf install -y -q xorg-x11-server-Xvfb xorg-x11-xauth dejavu-sans-fonts util-linux >/dev/null
    ;;
  arch)
    pacman -Syu --noconfirm --quiet xz ffmpeg pipewire pipewire-jack wireplumber gtk3 nss libxss \
      alsa-lib libatomic fontconfig >/dev/null
    pacman -S --noconfirm --quiet xorg-server-xvfb xorg-xauth ttf-dejavu >/dev/null
    ;;
  *) echo "No recipe for $ID" >&2; exit 2 ;;
esac

useradd -m ada 2>/dev/null || adduser --disabled-password --gecos '' ada
case "$FILE" in
  *.deb) ROOT=/opt/krasibeats KB=krasibeats ;;
  *)
    # A container has no systemd session: the installer must say so and still install.
    su ada -c "cd ~ && tar -xf '$FILE' && cd krasibeats-*/ && ./install.sh"
    ROOT=/home/ada/.local/lib/krasibeats/current KB=/home/ada/.local/bin/krasibeats
    ;;
esac
su ada -c "ELECTRON_RUN_AS_NODE=1 '$ROOT/electron/electron' /smoke/smoke.mjs '$ROOT' '$KB' /shots"
