#!/usr/bin/env bash
# Spustí HyprWeather v samostatném okně.
#
#   ./run.sh                      aplikace, okno 1316 × 1396
#   ./run.sh shapes               galerie tvarů sloupce
#   ./run.sh styles               kódování intenzity
#   ./run.sh inapp                tvary sloupce ve skutečném srážkovém panelu
#   ./run.sh --capture=out.png    vykreslí mimo obrazovku, uloží PNG a skončí
#
# V běžícím okně se stránky přepínají klávesami 1 / 2 / 3 / 4.
set -euo pipefail
cd -- "$(dirname -- "$0")"

if [[ -z "${ELECTRON:-}" ]]; then
  for candidate in electron43 electron39 electron "$PWD/node_modules/.bin/electron"; do
    if command -v "$candidate" >/dev/null; then ELECTRON="$candidate"; break; fi
  done
fi
if [[ -z "${ELECTRON:-}" ]] || ! command -v "$ELECTRON" >/dev/null; then
  echo "Electron nenalezen. Spusť npm ci nebo nainstaluj systémový Electron." >&2
  exit 1
fi

# Zkratky názvů stránek
case "${1:-}" in
  app)         PAGE="index.html";              shift ;;
  shapes|bars) PAGE="lab/bar-shapes.html";   shift ;;
  styles)      PAGE="lab/precip-styles.html"; shift ;;
  inapp)       PAGE="lab/shapes-in-app.html";  shift ;;
  *)           PAGE="index.html" ;;
esac

# Vlastní --page= od uživatele má přednost před zkratkou výše.
for arg in "$@"; do
  case "$arg" in --page=*) PAGE="" ;; esac
done

PAGE_ARG=()
[ -n "$PAGE" ] && PAGE_ARG=(--page="$PAGE")

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "Node.js a npm jsou potřeba pro sestavení animovaného pozadí." >&2
  exit 1
fi
(
  cd WeatherAnimationLab
  if [[ ! -x node_modules/.bin/vite || package-lock.json -nt node_modules/.package-lock.json ]]; then
    npm ci --legacy-peer-deps --no-audit --no-fund
  fi
  npm run build
)

exec "$ELECTRON" \
  --ozone-platform-hint=auto \
  --enable-features=WaylandWindowDecorations \
  devshell "${PAGE_ARG[@]}" "$@"
