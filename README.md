# SimpleClock

A single-page, no-build web dashboard for a landscape Android phone with a damaged screen. The dead horizontal band is a reserved, pure-black layer; all dashboard content and all calibration controls live in the top and bottom zones only.

## Run it

Do not open it through `file://` if you want the PWA/service worker to work. Serve the folder over HTTP:

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080` on the phone (or use your computer's LAN IP), then use the browser menu to install the app. It is configured for fullscreen, landscape display and an offline app shell.

The dashboard is hardcoded to Howrah, so it does not use browser geolocation or ask for location permission.

On the phone, tapping the dashboard enters fullscreen. Tapping again exits. The page also requests the Wake Lock API and re-acquires it when the page becomes visible.

## Clock and location

The top clock shows hours, minutes, and seconds and updates on each second.

The dashboard is hardcoded to Howrah, West Bengal (22.58, 88.3294). It does not request browser location permission. The ↻ button refreshes weather and AQI for Howrah. If you installed the PWA before an update, close and reopen it, or reinstall it, so the new service worker loads.

## Deploy on Vercel

Import the GitHub repository in Vercel and use:

- Framework Preset: **Other**
- Build Command: leave blank
- Output Directory: leave as the project root (`.`)

`vercel.json` already sets `framework` to `null` (Other), skips the build, and serves the root directory. No build step or Node dependencies are required. The service worker and manifest are included in the static output.

## Dead-band calibration

Long-press anywhere outside the dead band (about 1.2 seconds) to open calibration. Use the large +/− buttons to move the top and bottom edges in 0.5% steps. Values save to `localStorage` immediately. Calibration is clamped to a usable range: top edge 30–60%, bottom edge 40–75%, with at least a 5% gap. **SWAP TOP / BOTTOM** mirrors the band for a phone turned the other way; **RESET** returns to 43%/64%; **DONE** exits.

The calibration panels are clipped to the top and bottom zones, and the red overlay is drawn only in the dead band. The page has no scrolling and uses `overflow: hidden` on every zone.

## Weather / AQI data

- Weather: Open-Meteo Forecast API, current temperature, apparent temperature, WMO weather code, day/night flag, and daily precipitation probability.
- Air quality: Open-Meteo Air Quality API, `current=us_aqi` (US AQI).
- Refresh: every 15 minutes. Failures keep the last values and show when they were updated. If both requests fail with no previous data, the dashboard says so.
- Location: hardcoded to Howrah, West Bengal (22.58, 88.3294). No browser geolocation is requested. The ↻ button refreshes weather and AQI for Howrah.

## Files

- `index.html` — three-row structure, dashboard and calibration controls
- `styles.css` — layout, typography, dead band, flash, calibration
- `app.js` — clock, weather/AQI fetching, timer, calibration, wake lock, fullscreen
- `manifest.webmanifest` — installable PWA metadata (fullscreen, landscape)
- `sw.js` — offline cache for the app shell
- `vercel.json` — static Vercel configuration (Other framework, no build)
- `icons/` — 192/512 and maskable icons

## Notes

- No API key, no build step, no external font or icon requests.
- The main clock plays a quiet tick every second through Web Audio. Browsers require a tap or key press before audio can start, so the tick begins after your first interaction; the timer START tap also unlocks it.
- When the countdown finishes, a 5-second alarm plays (alternating two tones in ten short beeps). Tapping anywhere on the screen stops it early. The alarm also stops if you reset, adjust or restart the timer. If audio is blocked, the bottom-zone flash still happens.
- The countdown has no preset buttons. Use the large rotating dial (1–59 minutes) or the −1/START/PAUSE/RESET controls. ±1 minute adjusts the remaining time while running, or the remaining/base time when paused or ready. Maximum duration is 59 minutes.
