#!/usr/bin/env bash
# Instalace HyprWeather pro Arch / CachyOS.
set -euo pipefail

fail() { echo "HyprWeather: $*" >&2; exit 1; }

[[ "${HOME:-}" == /* ]] || fail "Chybí absolutní cesta HOME."
for tool in git node npm; do
  command -v "$tool" >/dev/null || fail "Chybí příkaz $tool."
done

repo=https://github.com/ka-capek/hyprweather.git
target="$HOME/.local/share/hyprweather"
applications="$HOME/.local/share/applications"
mkdir -p -- "$HOME/.local/share"

# Cizí adresář, symlink ani vlastní rozpracované změny nikdy nepřepisuj.
if [[ -e "$target" || -L "$target" ]]; then
  [[ ! -L "$target" && -d "$target/.git" ]] || fail "Adresář $target už existuje a není instalací HyprWeather."
  origin="$(git -C "$target" remote get-url origin)"
  [[ "${origin%.git}" == "${repo%.git}" ]] || fail "Adresář $target má jiný vzdálený repozitář."
  [[ "$(git -C "$target" branch --show-current)" == main ]] || fail "$target není na větvi main."
  changes="$(git -C "$target" status --porcelain)"
  [[ -z "$changes" ]] || fail "$target obsahuje místní změny. Instalace je ponechala beze změny."
  git -C "$target" pull --ff-only origin main
else
  git clone --depth 1 -- "$repo" "$target"
fi

if [[ -n "${ELECTRON:-}" ]]; then
  command -v "$ELECTRON" >/dev/null || fail "Nelze spustit ELECTRON=$ELECTRON."
elif ! command -v electron43 >/dev/null && ! command -v electron39 >/dev/null &&
     ! command -v electron >/dev/null && [[ ! -x "$target/node_modules/.bin/electron" ]]; then
  command -v sudo >/dev/null && command -v pacman >/dev/null || fail "Nejprve nainstaluj Electron."
  echo ">> Instaluji Electron…"
  sudo pacman -S --noconfirm --needed electron43 || sudo pacman -S --noconfirm --needed electron
fi

mkdir -p -- "$applications"
cat > "$applications/hyprweather.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=HyprWeather
Exec="${target//%/%%}/run.sh"
Icon=weather-clear-night
Terminal=false
DESKTOP

# run.sh při prvním spuštění sestaví oblohu. Chyby sestavení se tím neztratí.
echo ">> Spouštím HyprWeather…"
exec "$target/run.sh"
