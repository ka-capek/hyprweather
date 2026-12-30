# HyprWeather

A Linux weather app for the side of my 49" monitor. The animated sky and
layout take inspiration from iOS Weather. [AGENTS.md](AGENTS.md) records
the design decisions and development history in Czech.

## Using the app

- Click the city to search for another location. Your choice is saved until
  you select **Use current location**, which estimates your location by IP
  using GeoJS or ipwho.is.
- The forecast uses the city's local time. The 12-hour precipitation graph
  combines 15-minute forecasts into half-hour bars, with an hourly fallback.
  The other panels show the next 24 hours in three-hour steps and five days
  of highs and lows.
- Live data refreshes every ten minutes. If a request fails, the app shows
  the age of the last cached forecast and retries after a minute.
- Use the speaker button to adjust volume or press **M** to mute. The app
  remembers both settings. Calm, clear weather is silent.
- On Hyprland, **Mute on other workspaces** is off by default. Enabling it
  fades the audio when you leave the app's workspace. Returning respects
  manual mute. Changing focus alone has no effect on audio.

## Install on Arch or CachyOS

Install Git, Node.js and npm first. The installer uses a system Electron
when available. Otherwise it asks `sudo pacman` to install `electron43`,
falling back to `electron`.

```bash
curl -fsSL https://raw.githubusercontent.com/ka-capek/hyprweather/main/install.sh | bash
```

The installer clones into `~/.local/share/hyprweather`, adds an application
menu entry and runs the app. Running it again fast-forwards a clean checkout
of this repository on `main`. It stops if the directory contains local
changes or belongs to another project.

## Run from a checkout

Use Node.js 22.12 or newer and npm. The launcher builds the sky before
opening the window. It looks for a system Electron first, then the local
one installed by `npm ci`. Set `ELECTRON` to select a specific executable.

```bash
npm ci
./run.sh
```

The sky follows the selected city's weather and time of day. Rendering
pauses when the document or window is hidden, the window is minimized,
or Hyprland reports the workspace is off screen. Rain and snow contacts
also stop animating in dry weather. Web Audio suspends after the fade
when muted or idle.

For a snapshot of visibility, the contact animation loop and Web Audio
state, run `./run.sh '--page=index.html?perf'`, open DevTools with **F12**
and enter `window.hyprweatherPerf()` in the console. There is no overlay.
Frame rate and HDR output still need checking on the target GPU and display.

## Tests and packages

After `npm ci`, run the same checks as CI.

```bash
node --test tests/*.cjs
npm run build:sky
node --test WeatherAnimationLab/*.test.js
```

`npm run dist -- --publish never` builds an AppImage and a pacman package
under `release/`. The pacman build needs `bsdtar`. A manual Release workflow
run produces a downloadable artifact. Pushing a `v*` tag matching the
package version also publishes the packages and SHA-256 checksums on GitHub.

## Credits

[Open-Meteo](https://open-meteo.com/) supplies forecast data under CC BY 4.0
and city search using [GeoNames](https://www.geonames.org/). No account
or API key is required. Inter is licensed under the SIL Open Font License 1.1.
See [ASSETS.md](ASSETS.md) for asset credits and [LICENSE](LICENSE) for
the project's GPL license.
