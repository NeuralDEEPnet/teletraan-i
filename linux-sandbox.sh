#!/bin/sh
# Lets agents and the app's window have a sandbox on Linux. This needs your password once, because it installs two
# packages, and on Ubuntu 24.04 and later it adds two rules: one for bubblewrap, and one for the app.
set -eu

needed=
command -v bwrap > /dev/null || needed=bubblewrap
command -v socat > /dev/null || needed="$needed socat"
if [ -n "$needed" ]; then
  if command -v apt-get > /dev/null; then sudo apt-get update && sudo apt-get install --yes $needed
  elif command -v dnf > /dev/null; then sudo dnf install --assumeyes $needed
  elif command -v pacman > /dev/null; then sudo pacman -S --noconfirm $needed
  elif command -v zypper > /dev/null; then sudo zypper --non-interactive install $needed
  else
    echo "Install these with your package manager, and then run this again: $needed"
    exit 1
  fi
fi

allow() {
  printf 'abi <abi/4.0>,\nprofile %s "%s" flags=(unconfined) { userns, }\n' "$1" "$2" | sudo tee "/etc/apparmor.d/$1" > /dev/null
  sudo apparmor_parser --replace "/etc/apparmor.d/$1"
}
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2> /dev/null)" = 1 ]; then
  # Ubuntu comes with a rule for bubblewrap that is too tight for this.
  if [ -e /etc/apparmor.d/bwrap-userns-restrict ]; then
    sudo ln -sf /etc/apparmor.d/bwrap-userns-restrict /etc/apparmor.d/disable/
    sudo apparmor_parser --remove /etc/apparmor.d/bwrap-userns-restrict 2> /dev/null || true
  fi
  allow bwrap /usr/bin/bwrap
  allow teletraan "$(cd "$(dirname "$0")" && pwd -P)/node_modules/electron/dist/electron"
fi
echo "Agents can make their sandbox now."
