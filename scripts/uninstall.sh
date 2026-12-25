#!/usr/bin/env bash
# Removes what install.sh put in place for you. Your songs and settings stay.
exec "$(dirname "$(readlink -f "$0")")/install.sh" --uninstall
