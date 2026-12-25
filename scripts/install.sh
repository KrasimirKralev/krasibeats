#!/usr/bin/env bash
# Installs KrasiBeats for you alone, without root: from an unpacked release or from a checkout.
# usage: install.sh               install this version, or update to it
#        install.sh --rollback    go back to the version you had before
# To remove the program: uninstall.sh. Neither of them touches your songs or settings.
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"

LIB="${HOME:?}/.local/lib/krasibeats"
BEFORE="$LIB/before-install"
COMMAND="$HOME/.local/bin/krasibeats"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
ENTRY="$DATA/applications/krasibeats-app.desktop"
ENGINE=krasibeats-engine.service CORE=krasibeats-core.service
# The first line of every file this script writes: how it knows its own again.
MARK="# Written by install.sh of KrasiBeats. The next update replaces this file."

say() { printf '%s\n' "$*"; }
refuse() {
  printf '%s\n' "$@" >&2
  exit 1
}
short() { printf '%s' "${1/#"$HOME"/\~}"; }

has_systemd() { systemctl --user show-environment >/dev/null 2>&1; }

version_of() { sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$1/package.json" 2>/dev/null; }
# How a version is named to people: its number, and where it runs from when that is a checkout.
name_of() {
  if [ -L "$1" ]; then
    printf '%s from the checkout %s' "$(version_of "$1")" "$(short "$(readlink "$1")")"
  else
    basename "$1"
  fi
}

# Changing the program under a song that plays would stop it; under a take, end it.
refuse_while_busy() {
  local what
  if what="$("$ROOT/bin/kb" busy 2>/dev/null)"; then
    refuse "KrasiBeats is $what. Stop it or wait for its end, then run this again: nothing has changed."
  fi
}

# --- what is ours --------------------------------------------------------------------------------

there() { [ -e "$1" ] || [ -L "$1" ]; } # a link that leads nowhere is there as well
written_by_us() { [ -f "$1" ] && grep -qxF "$MARK" "$1"; }
our_command() { [ -L "$COMMAND" ] && [ "$(readlink "$COMMAND")" = "$LIB/current/bin/krasibeats" ]; }
# The installer before this one wrote a menu entry too; its launcher had this name.
from_the_old_installer() { grep -q '^Exec=.*/bin/krasibeats-app$' "$1"; }

# Fills a template of the version in use into a file. What was there before the first installation is
# kept, for --rollback and for uninstall.sh; one of ours that was changed by hand since, beside it.
write() { # <template> <file>
  local text kept path="$LIB/current"
  if there "$2" && ! written_by_us "$2"; then
    mkdir -p "$BEFORE"
    kept="$BEFORE/$(basename "$2")"
    if there "$kept"; then
      kept="$kept.changed"
      NOTES+=("$(short "$2") was changed by hand and is replaced. Your text is in $(short "$kept")")
    fi
    cp -pP "$2" "$kept"
  fi
  text="$(<"$LIB/current/share/$1")"
  mkdir -p "$(dirname "$2")"
  # Quoted: an & in the path is only a letter. % has a meaning in units and menu entries.
  printf '%s\n%s\n' "$MARK" "${text//@ROOT@/"${path//%/%%}"}" > "$2.new"
  mv -f "$2.new" "$2"
}

# The other way round: ours goes, what was there before comes back.
unwrite() { # <file>
  local kept
  kept="$BEFORE/$(basename "$1")"
  if there "$1" && ! written_by_us "$1"; then
    if there "$kept"; then
      NOTES+=("$(short "$1") was changed by hand, so it stays." \
        "  What was there before KrasiBeats is in $(short "$kept")")
    fi
    return
  fi
  if there "$kept"; then
    mkdir -p "$(dirname "$1")"
    mv -f "$kept" "$1"
  else
    rm -f "$1"
  fi
}

# --- putting it in place -------------------------------------------------------------------------

check_this_copy() {
  local missing=()
  if [ "$(id -u)" = 0 ]; then
    refuse "Run this as yourself, not as root: it installs KrasiBeats for one user."
  fi
  if [ "$CHECKOUT" = 1 ]; then
    [ -x "$ROOT/node_modules/electron/dist/electron" ] ||
      missing+=("  npm ci && node node_modules/electron/install.js")
    [ -x "$ROOT/build/engine-dist/krasibeats-engine" ] || missing+=("  scripts/build-engine.sh")
    [ -e "$ROOT/screen/dist/index.html" ] || missing+=("  npm run screen:build")
    [ ${#missing[@]} = 0 ] || refuse "This checkout is not built yet. In $ROOT run:" "${missing[@]}"
    return
  fi
  [ "$(uname -m)" = x86_64 ] ||
    refuse "This release is for 64-bit Intel and AMD computers; this one is $(uname -m)."
  for part in package.json engine/krasibeats-engine electron/electron screen/dist/index.html; do
    [ -e "$ROOT/$part" ] || refuse "This copy is not whole ($part is missing): unpack the release again."
  done
}

copy_program() {
  local to="$LIB/versions/$NAME" need free
  # What an uninstallation could not put back may be there still.
  if [ -d "$LIB" ] && [ ! -d "$LIB/versions" ] && ls -A "$LIB" | grep -qvx "$(basename "$BEFORE")"; then
    refuse "$(short "$LIB") belongs to something else: move it away first, then run this again."
  fi
  if [ "$ROOT" = "$(readlink -f "$to")" ]; then return; fi # the installed copy itself was run
  if [ "$CHECKOUT" = 1 ]; then
    mkdir -p "$LIB/versions"
    ln -sfn "$ROOT" "$to"
    return
  fi
  need=$(($(du -sk "$ROOT" | cut -f1) / 1024 + 50))
  mkdir -p "$HOME/.local/lib"
  free=$(($(df -k --output=avail "$HOME/.local/lib" | tail -n 1) / 1024))
  if [ "$free" -lt "$need" ]; then
    refuse "There is not enough room in $(short "$HOME/.local/lib"): it needs $need MB and $free MB are free."
  fi
  mkdir -p "$LIB/versions"
  # Copied beside it first: a copy that breaks off leaves the version in use alone.
  rm -rf "$LIB/versions/.new" "$LIB/versions/.old"
  cp -a "$ROOT" "$LIB/versions/.new"
  if [ -e "$to" ]; then mv -T "$to" "$LIB/versions/.old"; fi
  mv -T "$LIB/versions/.new" "$to"
  rm -rf "$LIB/versions/.old"
}

# Moves a link in one step: whoever starts in between finds the version before or this one.
point() { # <link> <to>
  ln -sfn "$2" "$1.new"
  mv -Tf "$1.new" "$1"
}

# Links, units and the menu entry for the version `current` leads to. Fills NOTES.
put_in_place() {
  local app="$LIB/current/app"
  if our_command || { [ ! -e "$COMMAND" ] && [ ! -L "$COMMAND" ]; }; then
    mkdir -p "$(dirname "$COMMAND")"
    ln -sfn "$LIB/current/bin/krasibeats" "$COMMAND"
  else
    NOTES+=("$(short "$COMMAND") belongs to another program and stays as it is.")
  fi
  if [ ! -e "$ENTRY" ] || written_by_us "$ENTRY" || from_the_old_installer "$ENTRY"; then
    write krasibeats-app.desktop.in "$ENTRY"
    mkdir -p "$DATA/icons/hicolor/scalable/apps" "$DATA/icons/hicolor/256x256/apps"
    cp "$app/icon.svg" "$DATA/icons/hicolor/scalable/apps/krasibeats-app.svg"
    cp "$app/icon.png" "$DATA/icons/hicolor/256x256/apps/krasibeats-app.png"
    update-desktop-database "$DATA/applications" 2>/dev/null || true
  else
    NOTES+=("$(short "$ENTRY") belongs to another program and stays as it is.")
  fi
  write "units/$ENGINE.in" "$UNITS/$ENGINE"
  write "units/$CORE.in" "$UNITS/$CORE"
}

# The process of the core that runs now, if there is one.
core_pid() { "$ROOT/bin/kb" status 2>/dev/null | sed -n 's/.*running (pid \([0-9]*\),.*/\1/p'; }

# Only what already runs is started again: the window starts the sound when it is opened.
restart_sound() {
  local before
  before="$(core_pid)" || true
  if ! has_systemd; then
    if [ -n "$before" ]; then
      NOTES+=("The version before still runs. When you are done, end its sound engine and its core (kill $before)," \
        "then start the new ones as below.")
    fi
    NOTES+=("This computer has no systemd for users, so the sound does not start with the window." \
      "  Start these two first: $(short "$LIB")/current/bin/krasibeats-engine-start" \
      "                         $(short "$LIB")/current/bin/krasibeats-core-start")
    return
  fi
  systemctl --user daemon-reload
  if "$ROOT/bin/kb" busy >/dev/null 2>&1; then
    NOTES+=("A song began to play meanwhile, so the version before still runs. When you are done:" \
      "  systemctl --user restart $ENGINE $CORE")
    return
  fi
  systemctl --user reset-failed "$ENGINE" "$CORE" 2>/dev/null || true
  systemctl --user try-restart "$ENGINE" "$CORE" ||
    NOTES+=('The sound did not start again: "krasibeats doctor" says what to do.')
  if [ -n "$before" ] && [ "$(core_pid)" = "$before" ]; then
    NOTES+=("The version before still runs: its core was started by hand. When you are done: kill $before")
  fi
  if systemctl --user is-active --quiet krasibeats-screen.service; then
    NOTES+=("The open window still runs the version before: close it and open it again.")
  fi
}

print_notes() {
  if [ ${#NOTES[@]} -gt 0 ]; then printf '\n'; printf '%s\n' "${NOTES[@]}"; fi
}

# --- the four things it does ---------------------------------------------------------------------

install() {
  local was old
  if [ -e "$ROOT/engine/CMakeLists.txt" ]; then
    CHECKOUT=1 NAME=checkout # it has the sources of the engine
  else
    CHECKOUT=0 NAME="$(version_of "$ROOT")"
  fi
  check_this_copy
  refuse_while_busy
  copy_program
  was="$(readlink "$LIB/current" 2>/dev/null || true)"
  if [ -n "$was" ] && [ "$was" != "versions/$NAME" ]; then point "$LIB/previous" "$was"; fi
  point "$LIB/current" "versions/$NAME"
  put_in_place
  restart_sound
  # The version in use and the one before stay; a version takes some 400 MB.
  for old in "$LIB"/versions/*; do
    case "versions/$(basename "$old")" in
      "$(readlink "$LIB/current")" | "$(readlink "$LIB/previous" 2>/dev/null)") ;;
      *) rm -rf "$old" ;;
    esac
  done

  say "KrasiBeats $(name_of "$LIB/versions/$NAME") is installed for you alone."
  how_to_run
  say
  say "  Program   $(short "$LIB/versions/$NAME")"
  if our_command; then say "  Command   $(short "$COMMAND")"; fi
  if has_systemd; then say "  Services  krasibeats-engine and krasibeats-core, yours alone; they start with the window"; fi
  if [ -d "$LIB/previous/bin" ]; then
    say "  Go back   $(short "$LIB")/current/scripts/install.sh --rollback   (to $(version_of "$LIB/previous"))"
  elif [ -d "$BEFORE" ]; then
    say "  Go back   $(short "$LIB")/current/scripts/install.sh --rollback   (to what you had before)"
  fi
  say "  Remove    $(short "$LIB")/current/scripts/uninstall.sh"
  what_is_lacking
  print_notes
}

# In the doctor's words. Nothing at all on a computer that has everything.
what_is_lacking() {
  local lacks
  lacks="$("$LIB/current/bin/kb" doctor --lacking 2>/dev/null)" || true
  if [ -n "$lacks" ]; then
    NOTES+=("This computer still lacks something KrasiBeats needs:" "$lacks" "Check it again with: $RUN doctor")
  fi
}

# Sets RUN to a command that works right now, on this computer.
how_to_run() {
  RUN="$(short "$LIB")/current/bin/krasibeats"
  if our_command; then
    RUN=krasibeats
    case ":$PATH:" in
      *":$(dirname "$COMMAND"):"*) ;;
      *)
        RUN="$(short "$COMMAND")"
        NOTES+=("$(short "$(dirname "$COMMAND")") is not on your PATH yet: on most systems the short name works after the next login.")
        ;;
    esac
  fi
  if written_by_us "$ENTRY"; then say "Open it from your app menu, or run: $RUN"; else say "Run it with: $RUN"; fi
}

rollback() {
  local now back
  now="$(readlink "$LIB/current" 2>/dev/null || true)"
  back="$(readlink "$LIB/previous" 2>/dev/null || true)"
  if [ -n "$now" ] && [ -x "$LIB/previous/bin/krasibeats" ]; then
    refuse_while_busy
    point "$LIB/current" "$back"
    point "$LIB/previous" "$now"
    put_in_place
    restart_sound
    say "KrasiBeats $(name_of "$LIB/$back") is in use again."
    say "$(name_of "$LIB/$now") is still there: the same command goes forward to it."
    print_notes
  elif [ -n "$now" ] && [ -d "$BEFORE" ]; then
    refuse_while_busy
    take_away
    rm -f "$LIB/current" "$LIB/previous"
    rmdir "$BEFORE" 2>/dev/null || true
    restart_sound
    say "What you had before KrasiBeats $(name_of "$LIB/$now") is in use again."
    say "To take the new version again: $LIB/$now/scripts/install.sh"
    print_notes
  else
    refuse "There is no earlier version here to go back to."
  fi
}

# Everything outside of our own folder.
take_away() {
  local icon
  if our_command; then rm -f "$COMMAND"; fi
  if written_by_us "$ENTRY" && [ ! -e "$BEFORE/$(basename "$ENTRY")" ]; then
    for icon in scalable/apps/krasibeats-app.svg 256x256/apps/krasibeats-app.png; do
      rm -f "$DATA/icons/hicolor/$icon"
    done
  fi
  unwrite "$ENTRY"
  unwrite "$UNITS/$ENGINE"
  unwrite "$UNITS/$CORE"
  update-desktop-database "$DATA/applications" 2>/dev/null || true
}

uninstall() {
  local unit ours=() older=()
  if [ ! -d "$LIB/versions" ]; then
    say "KrasiBeats is not installed here: there is nothing to remove."
    return
  fi
  refuse_while_busy
  if has_systemd; then
    systemctl --user stop krasibeats-screen.service 2>/dev/null || true
    for unit in "$CORE" "$ENGINE"; do
      if there "$UNITS/$unit" && ! written_by_us "$UNITS/$unit"; then continue; fi
      # Whether it starts at login goes by the name of the unit: an older one of that name keeps it.
      if there "$BEFORE/$unit"; then older+=("$unit"); else ours+=("$unit"); fi
    done
    [ ${#older[@]} = 0 ] || systemctl --user stop "${older[@]}" || true
    [ ${#ours[@]} = 0 ] || systemctl --user disable --now "${ours[@]}" || true
  fi
  take_away
  if has_systemd; then systemctl --user daemon-reload; fi
  rm -rf "$LIB/versions" "$LIB/current" "$LIB/previous"
  # Not emptied by force: it may hold the only copy of something.
  rmdir "$BEFORE" 2>/dev/null || true
  rmdir "$LIB" 2>/dev/null || true
  say "KrasiBeats is removed. Your songs (~/Music/KrasiBeats, or the folder you chose) and your settings"
  say "($(short "${XDG_CONFIG_HOME:-$HOME/.config}/krasibeats")) are still there."
  if [ -d "${XDG_CONFIG_HOME:-$HOME/.config}/KrasiBeats" ]; then
    say "So is what the window kept for itself: $(short "${XDG_CONFIG_HOME:-$HOME/.config}/KrasiBeats")"
  fi
  if [ -e /etc/apparmor.d/krasibeats-app ]; then
    say "Its AppArmor profile needs root to go: sudo rm /etc/apparmor.d/krasibeats-app"
  fi
  print_notes
}

main() {
  NOTES=()
  case "${1:-}" in
    '') install ;;
    --rollback) rollback ;;
    --uninstall) uninstall ;;
    -h | --help) sed -n '2,5p' "$ROOT/scripts/install.sh" | sed 's/^# \{0,1\}//' ;;
    *) refuse "Unknown option: $1 (see --help)" ;;
  esac
}
# On one line, so bash has read all of it before a version, and this file with it, is replaced.
main "$@"; exit
