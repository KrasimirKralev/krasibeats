#!/usr/bin/env bash
# Lets the KrasiBeats window use the browser's sandbox on Ubuntu, which allows the user namespaces it
# needs only to programs with an AppArmor profile. Asks once for the administrator's password.
# Without it the window works too: it only shows the program's own page.
# Undo: sudo rm /etc/apparmor.d/krasibeats-app
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
. "$ROOT/bin/lib.sh"
need_electron
case "$(window_sandbox)" in
  on)
    echo "The window can already use its sandbox: nothing to do."
    exit 0
    ;;
  namespaces)
    echo "User namespaces are switched off on this system, which a profile cannot change." >&2
    exit 1
    ;;
esac

ALLOWED="$(readlink -f "$ELECTRON")"
# An update puts the next version beside this one: the profile covers them all.
case "$ALLOWED" in
  */.local/lib/krasibeats/versions/*) ALLOWED="${ALLOWED%/versions/*}/versions/*/electron/electron" ;;
esac
case "$ALLOWED" in
  *[[:space:]\"]*)
    echo "An AppArmor profile cannot name a path with a space or a quote: $ALLOWED" >&2
    exit 1
    ;;
esac
ABI=4.0
if [ -e /etc/apparmor.d/abi/5.0 ]; then ABI=5.0; fi
PROFILE="$(mktemp "${XDG_RUNTIME_DIR:-/tmp}/krasibeats-apparmor.XXXXXX")"
trap 'rm -f "$PROFILE"' EXIT
cat > "$PROFILE" <<TEXT
# Same shape as Ubuntu's own profiles for Chrome and VS Code: it allows everything, gives the program
# a name, and lets it create the user namespaces the browser's sandbox needs.
abi <abi/$ABI>,
include <tunables/global>

profile krasibeats-app $ALLOWED flags=(unconfined) {
  userns,
  @{exec_path} mr,

  include if exists <local/krasibeats-app>
}
TEXT
ASK=pkexec
command -v pkexec >/dev/null || ASK=sudo
# The profile reaches root as a file, never as part of the command line.
"$ASK" sh -c 'install -m 0644 "$1" /etc/apparmor.d/krasibeats-app && apparmor_parser -r /etc/apparmor.d/krasibeats-app' sh "$PROFILE"
echo "Done: the window uses its sandbox from its next start."
