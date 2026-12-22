#!/bin/sh
# Installs Teletraan I, or brings it up to date:
#   curl -fsSL https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install.sh | sh
# Everything goes into ~/.teletraan/program, and one small file goes on your PATH.
set -eu

stop() {
  printf '%s\n' "$*" >&2
  exit 1
}

# In one piece, so that a download that breaks off does nothing.
install_teletraan() {
  command -v git > /dev/null || stop "Teletraan I needs Git. Get it from https://git-scm.com"
  version=$(node -p 'process.versions.node' 2> /dev/null || echo 0.0)
  minor=${version#*.}
  [ "${version%%.*}" -gt 22 ] || { [ "${version%%.*}" -eq 22 ] && [ "${minor%%.*}" -ge 18 ]; } ||
    stop "Teletraan I needs Node 22.18 or later. Get it from https://nodejs.org"

  program=$HOME/.teletraan/program
  new=$program.new
  rm -rf "$new"
  mkdir -p "$new"
  trap 'rm -rf "$new"' EXIT

  echo "Getting Teletraan I ..."
  curl -fsSL "${TELETRAAN_FROM:-https://github.com/NeuralDEEPnet/teletraan-i/archive/refs/heads/main.tar.gz}" -o "$new/program.tar.gz"
  tar -xzf "$new/program.tar.gz" -C "$new" --strip-components 1
  rm "$new/program.tar.gz"
  # Leaves out a second Claude Code of 300 MB, because agents run on your own.
  (cd "$new" && npm ci --omit=dev --omit=optional --no-audit --no-fund --no-update-notifier --loglevel=error)
  rm -rf "$program"
  mv "$new" "$program"

  # Goes where your terminal looks already, if one of the usual places does.
  place=
  for folder in "$HOME/.local/bin" "$HOME/bin" "$(npm prefix --global)/bin"; do
    case ":$PATH:" in *":$folder:"*) [ -z "$place" ] && [ -w "$folder" ] && place=$folder ;; esac
  done
  [ -n "$place" ] || { place=$HOME/.local/bin && mkdir -p "$place"; }
  printf '#!/bin/sh\nexec node "$HOME/.teletraan/program/src/cli.ts" "$@"\n' > "$place/teletraan"
  chmod +x "$place/teletraan"

  if [ "$(uname)" = Linux ] && ! { bwrap --unshare-all --ro-bind / / true && socat -V > /dev/null; } 2> /dev/null; then
    printf '\nAgents work inside a sandbox, and your Linux needs one more step for that. It asks for your password.\n'
    sh "$program/linux-sandbox.sh" < /dev/null || printf 'You can do this later:\n  sh ~/.teletraan/program/linux-sandbox.sh\n'
  fi

  # The app is of use to everyone who has a screen.
  if [ "$(uname)" = Darwin ] || [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    echo "Getting the app ready. The first time, it downloads Electron, about 120 MB ..."
    if opens=$(node "$program/src/app/add-to-apps.ts"); then opens=$(printf '%s\n' "$opens" | tail -n 1)
    else opens="The app is not ready yet. To try that again, type: teletraan update"; fi
  fi

  printf '\nTeletraan I is installed. %s\n' "${opens:-}"
  echo "In a terminal, go to the project you want to work on, and type one of these:"
  echo "  teletraan app    opens a window"
  echo "  teletraan        stays in the terminal"
  if pgrep -f "Teletraan I.app/Contents/MacOS/Electron|$program/node_modules/electron/dist/electron $program" > /dev/null 2>&1; then
    printf '\nThe app is still open. To get the new version, close it and open it again.\n'
  fi
  case ":$PATH:" in
    *":$place:"*) ;;
    *) printf '\nYour terminal does not look in %s yet. To change that, add this line to ~/.profile or ~/.zshrc, and open a new terminal:\n  export PATH="%s:$PATH"\n' "$place" "$place" ;;
  esac
}

install_teletraan
