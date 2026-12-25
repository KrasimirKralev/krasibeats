# Shared by the programs in this folder, which set ROOT first.

# A packaged copy brings its own Electron, a checkout has npm's.
ELECTRON="$ROOT/electron/electron" PACKAGED=1
if [ ! -x "$ELECTRON" ]; then
  ELECTRON="$ROOT/node_modules/electron/dist/electron" PACKAGED=0
fi

need_electron() {
  if [ ! -x "$ELECTRON" ]; then
    echo "KrasiBeats is not set up in $ROOT yet: run \"npm ci && node node_modules/electron/install.js\" there" >&2
    exit 1
  fi
}

# Runs a TypeScript file in place of this shell. With ELECTRON_RUN_AS_NODE Electron is a Node, so
# nobody has to install one; a checkout takes the node on the PATH when it is new enough.
exec_node() {
  if [ "$PACKAGED" = 0 ] &&
    [ "$(node -p '+process.versions.node.split(".")[0] >= 24' 2>/dev/null)" = true ]; then
    exec node "$@"
  fi
  need_electron
  export ELECTRON_RUN_AS_NODE=1
  exec "$ELECTRON" "$@"
}

# The sound engine: the one KB_ENGINE_BIN names, this copy's own, or what a checkout has built.
engine_file() {
  local file="${KB_ENGINE_BIN:-$ROOT/engine/krasibeats-engine}"
  [ -x "$file" ] || file="$ROOT/build/engine-dist/krasibeats-engine"
  printf '%s' "$file"
}

# Electron is the window, and the Node under everything else too. When this computer lacks libraries
# it needs, only the shell can say so: prints one line about it, or nothing.
window_lacks() {
  local missing install
  missing="$(LC_ALL=C ldd "$ELECTRON" 2>/dev/null | sed -n 's/^[[:space:]]*\([^ ]*\) => not found.*/\1/p')"
  [ -n "$missing" ] || return 0
  case "$(sed -n 's/^ID\(_LIKE\)\{0,1\}=//p' "${KB_SYSROOT:-}/etc/os-release" 2>/dev/null)" in
    *debian* | *ubuntu*) install='sudo apt install libgtk-3-0 libnss3 libgbm1 libasound2t64' ;;
    *fedora* | *rhel*) install='sudo dnf install gtk3 nss mesa-libgbm alsa-lib' ;;
    *arch*) install='sudo pacman -S gtk3 nss mesa alsa-lib' ;;
    *) install='GTK 3, NSS and GBM with your package manager' ;;
  esac
  echo "Window: cannot open without ${missing//$'\n'/ }. Install what is missing: $install"
}

# The profile of scripts/install-sandbox-profile.sh names the Electron it is for: one that was made
# for another copy does not help this one, which would then not start at all.
profile_covers_electron() {
  local allowed
  allowed="$(sed -n 's/^profile krasibeats-app "\{0,1\}\([^"]*\)"\{0,1\} flags=.*/\1/p' \
    "${KB_SYSROOT:-}/etc/apparmor.d/krasibeats-app" 2>/dev/null)" || return 1
  # Unquoted on purpose: the path may hold a * for the version.
  # shellcheck disable=SC2053
  [ -n "$allowed" ] && [[ "$(readlink -f "$ELECTRON")" == $allowed ]]
}

# Whether the window can run in the browser's own sandbox: "on", or what stands in its way:
# "apparmor" (Ubuntu allows the user namespaces it needs only to programs with a profile) or
# "namespaces" (switched off on this system). KB_SYSROOT: the tests' made-up /proc and /etc.
window_sandbox() {
  local helper sys="${KB_SYSROOT:-}/proc/sys"
  helper="$(dirname "$ELECTRON")/chrome-sandbox"
  if [ -u "$helper" ] && [ "$(stat -c %u "$helper")" = 0 ]; then
    echo on # root's helper, which the Debian package sets up, needs no namespaces
  elif [ "$(cat "$sys/user/max_user_namespaces" 2>/dev/null)" = 0 ] ||
    [ "$(cat "$sys/kernel/unprivileged_userns_clone" 2>/dev/null)" = 0 ]; then
    echo namespaces
  elif [ "$(cat "$sys/kernel/apparmor_restrict_unprivileged_userns" 2>/dev/null)" = 1 ] &&
    ! profile_covers_electron; then
    echo apparmor
  else
    echo on
  fi
}
