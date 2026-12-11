# SimpleClock

A single-page, no-build web dashboard for a landscape Android phone with a damaged screen. The dead horizontal band is a reserved, pure-black layer; all dashboard content and all calibration controls live in the top and bottom zones only.

## Run it

Do not open it through `file://` if you want the PWA/service worker to work. Serve the folder over HTTP:

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080` on the phone (or use your computer's LAN IP), then use the browser menu to install the app. It is configured for fullscreen, landscape display and an offline app shell.

Geolocation only works in a secure context: HTTPS or `localhost`. If you open the dashboard through a plain `http://` LAN IP, the browser will not provide a location fix. The dashboard then shows a fallback and an in-zone explanation; serve it over HTTPS or use a local tunnel if you need real device location.

On the phone, tapping the dashboard enters fullscreen. Tapping again exits. The page also requests the Wake Lock API and re-acquires it when the page becomes visible.

## Clock and location

The top clock shows hours, minutes, and seconds and updates on each second.

If the location status says unavailable, blocked, or timed out, the app retries automatically and also watches for a permission change. The ↻ button retries manually. Geolocation requires HTTPS or `localhost`. If the device still cannot produce a fix, the dashboard keeps the last weather (or uses the fallback city) and explains the reason in the top zone instead of freezing. If you installed the PWA before an update, close and reopen it, or reinstall it, so the new service worker loads.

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
- Location: browser geolocation. It has a 6-second watchdog, up to two automatic retries, and a permission-change listener; if the browser never answers or permission is denied/unavailable, the dashboard falls back to the configured `FALLBACK_LOCATION` in `app.js`, explains why in the top zone, and the ↻ button retries manually. That fallback is currently San Francisco (37.7749, -122.4194); change it to your city/coordinates if you want a different fixed fallback.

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
- The countdown uses Web Audio for the end chime; it needs a user gesture, which the START tap provides. The bottom-zone flash still happens if audio is blocked.
- The countdown has no preset buttons. Use the large rotating dial (1–59 minutes) or the −1/START/PAUSE/RESET controls. ±1 minute adjusts the remaining time while running, or the remaining/base time when paused or ready. Maximum duration is 59 minutes.
