#!/usr/bin/env bash
# HyprWeather installer
set -e

mkdir -p "$HOME/.local/share"
cd "$HOME/.local/share"
rm -rf hyprweather
git clone --depth 1 https://github.com/ka-capek/hyprweather.git
cd hyprweather

command -v makepkg >/dev/null || { echo "need base-devel"; exit 1; }

# sky animace vybuildovat ted, ať to bei behem prvniho spusteni rychle
( cd WeatherAnimationLab && npm ci --legacy-peer-deps --no-audit --no-fund && npm run build ) \
  || echo ">> lab build preskocen, bez vlivu na chod"

ELECTRON="$(command -v electron43 || command -v electron39 || command -v electron || true)"
if [ -z "$ELECTRON" ]; then
  echo ">> installuji electron (jednorazove, ~200 MB)"
  sudo pacman -S --noconfirm --needed electron43 || sudo pacman -S --noconfirm --needed electron
fi

mkdir -p ~/.local/share/applications
cat > ~/.local/share/applications/hyprweather.desktop <<EOF
[Desktop Entry]
Type=Application
Name=HyprWeather
Exec=$PWD/run.sh
Icon=weather-clear-night
Terminal=false
EOF

echo ">> hotovo, spoustim..."
./run.sh