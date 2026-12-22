#!/bin/sh
# Installs Teletraan I, or brings it up to date:
#   curl -fsSL https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install.sh | sh
# Everything goes into ~/.teletraan/program, and one small file goes on your PATH.
set -eu

stop() {
  printf '%s\n' "$*" >&2
  exit 1
}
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
(cd "$new" && npm ci --omit=dev --omit=optional --no-audit --no-fund --loglevel=error)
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

echo
echo "Teletraan I is installed. Go to the project you want to work on, and type one of these:"
echo "  teletraan        here in the terminal"
echo "  teletraan app    in a window of its own"
case ":$PATH:" in *":$place:"*) ;; *) printf '\nYour terminal does not look in %s yet. To change that, add this line to ~/.profile or ~/.zshrc, and open a new terminal:\n  export PATH="%s:$PATH"\n' "$place" "$place" ;; esac
