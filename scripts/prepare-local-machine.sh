#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
hidden=/etc/fonts/conf.d/99-studio-github-runner.conf
runner_fonts=(fonts-dejavu-core fonts-dejavu-mono fonts-noto-color-emoji)
playwright_fonts=(fonts-noto-color-emoji fonts-unifont xfonts-cyrillic xfonts-scalable fonts-liberation fonts-liberation2 fonts-ipafont-gothic fonts-wqy-zenhei fonts-tlwg-loma-otf fonts-freefont-ttf)

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

report() {
  echo "== $1"
  echo "node: $(node --version 2>/dev/null || echo none)"
  echo "font families:"
  { fc-list : family 2>/dev/null || true; } | sort -u | sed 's/^/  /'
  echo "Playwright browsers in ${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}:"
  ls "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" 2>/dev/null | sed 's/^/  /' || true
}

if [ "${1:-}" = --restore ]; then
  as_root rm -f "$hidden"
  as_root fc-cache -f >/dev/null
  echo "Fonts that were hidden to match the GitHub runner are visible again."
  exit 0
fi

if [ ! -f "$root/browser/node_modules/@playwright/test/cli.js" ]; then
  echo "Install the browser test dependencies first: npm ci --prefix browser --ignore-scripts" >&2
  exit 2
fi

report "before"

wanted="$(sed -n 's/^ *node-version: *//p' "$root"/.github/workflows/*.yml | sort -u)"
if [ "$(printf '%s\n' "$wanted" | wc -l)" != 1 ]; then
  echo "The workflows name more than one Node version: $wanted" >&2
  exit 2
fi
node_bin="$(command -v node || true)"
if [ "$(node --version 2>/dev/null)" != "v$wanted" ]; then
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) echo "No Node build for $(uname -m)" >&2; exit 2 ;;
  esac
  target="/opt/node-v$wanted-linux-$arch"
  if [ ! -x "$target/bin/node" ]; then
    download="$(mktemp -d)"
    trap 'rm -rf "$download"' EXIT
    file="node-v$wanted-linux-$arch.tar.xz"
    curl -sSfL -o "$download/$file" "https://nodejs.org/dist/v$wanted/$file"
    curl -sSfL -o "$download/SHASUMS256.txt" "https://nodejs.org/dist/v$wanted/SHASUMS256.txt"
    (cd "$download" && grep " $file\$" SHASUMS256.txt | sha256sum --check --status)
    as_root rm -rf "$target" "$target.partial"
    as_root mkdir -p "$target.partial"
    as_root tar -xJf "$download/$file" -C "$target.partial" --strip-components=1
    as_root mv "$target.partial" "$target"
  fi
  node_bin="$target/bin/node"
  echo "Node v$wanted is in $target. Put it first on PATH to match CI: export PATH=\"$target/bin:\$PATH\""
fi

as_root apt-get update -qq
as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends fontconfig "${runner_fonts[@]}" "${playwright_fonts[@]}" >/dev/null
(cd "$root" && env -u PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD "$node_bin" browser/node_modules/@playwright/test/cli.js install --with-deps chromium firefox webkit)

allowed=" ${runner_fonts[*]} ${playwright_fonts[*]} "
extra=()
as_root rm -f "$hidden"
as_root fc-cache -f >/dev/null
while IFS= read -r file; do
  owner="$(dpkg-query -S "$(readlink -f "$file")" 2>/dev/null | head -n 1 | cut -d: -f1 || true)"
  case "$allowed" in *" $owner "*) [ -n "$owner" ] && continue ;; esac
  extra+=("$file")
done < <(fc-list --format '%{file}\n' | sort -u)

if [ "${#extra[@]}" -gt 0 ]; then
  {
    echo '<?xml version="1.0"?>'
    echo '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">'
    echo '<fontconfig><selectfont><rejectfont>'
    printf '%s\n' "${extra[@]}" | sed 's/&/\&amp;/g; s/</\&lt;/g; s|.*|<glob>&</glob>|'
    echo '</rejectfont></selectfont></fontconfig>'
  } | as_root tee "$hidden" >/dev/null
  as_root fc-cache -f >/dev/null
  echo "Hidden ${#extra[@]} font files that the GitHub runner does not have (undo with $0 --restore):"
  printf '  %s\n' "${extra[@]}"
fi

PATH="$(dirname "$node_bin"):$PATH" report "after"
