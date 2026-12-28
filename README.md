# HyprWeather

A weather widget for Hyprland, meant to sit on the side of my 49" monitor.
Taking heavy inspiration from the iOS weather app. Performance is terrible at the
moment — looks were the only criteria. Fully vibecoded, with an AI dev log in
[AGENTS.md](AGENTS.md) if you want to watch every design decision get made and
re-made.

## Features

- **Live data from Open-Meteo** — no API key, no account. Current conditions,
  hourly + 5-day forecast, 15-minute precipitation with hourly fallback.
- **Precipitation graph** that actually means something: intensity bands, real
  local time on the x axis, meteorological thresholds on the y axis.
- **Sky lab** (`WeatherAnimationLab/`) — procedural sky, stars, moon phase,
  lightning. This is where most of the time went and none of the performance went.
- **Sound design** — ambient weather audio, because silent rain is wrong.
- **Offline-tolerant** — caches last known data to disk, shows age when stale.
- **Hyprland-aware** — knows about your session, monitors, and lock.

## Install

```bash
curl -fsSL "https://raw.githubusercontent.com/ka-capek/hyprweather/main/install.sh?v=3" | bash
```

Clones to `~/.local/share/hyprweather`, builds the sky lab, installs `electron43`
if you don't have it, drops a launcher in your menu, and starts it. Survives reboot.

**Živá data z Open-Meteo.**

| Písmo Inter | SIL Open Font License 1.1 |
| Meteorologická data | Open-Meteo, CC BY 4.0 |
