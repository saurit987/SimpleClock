(() => {
  "use strict";

  const STORAGE_KEY = "simpleclock.dashboard.band.v1";
  const REFRESH_MS = 15 * 60 * 1000;
  const LONG_PRESS_MS = 1200;
  const MIN_BAND_GAP = 5;
  const MIN_BAND_TOP = 30;
  const MAX_BAND_TOP = 60;
  const MIN_BAND_BOTTOM = 40;
  const MAX_BAND_BOTTOM = 75;
  const DEFAULT_BAND = { top: 43, bottom: 64 };

  // Used only if browser geolocation is denied or unavailable.
  // Replace these with your city and coordinates if you prefer a fixed fallback.
  const FALLBACK_LOCATION = {
    name: "San Francisco",
    latitude: 37.7749,
    longitude: -122.4194
  };

  const $ = (id) => document.getElementById(id);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const round1 = (value) => Math.round(value * 10) / 10;

  const app = $("app");
  const topStatus = $("topStatus");
  const flipClockEl = $("flipClock");
  const flipCards = Array.from(document.querySelectorAll(".flip-card"));
  const dayNameEl = $("dayName");
  const fullDateEl = $("fullDate");
  const placeNameEl = $("placeName");
  const refreshLocationEl = $("refreshLocation");
  const updatedAtEl = $("updatedAt");
  const temperatureEl = $("temperature");
  const feelsLikeEl = $("feelsLike");
  const conditionEl = $("condition");
  const conditionIconEl = $("conditionIcon");
  const rainChanceEl = $("rainChance");
  const aqiValueEl = $("aqiValue");
  const aqiLabelEl = $("aqiLabel");
  const timeLeftEl = $("timeLeft");
  const timerSelector = $("timerSelector");
  const dialTicks = $("dialTicks");
  const startPauseEl = $("startPause");
  const resetTimerEl = $("resetTimer");
  const minusMinEl = $("minusMin");
  const bottomZone = $("bottomZone");
  const liveRegion = $("liveRegion");
  const calibTop = $("calibTop");
  const calibBottom = $("calibBottom");
  const calibTopValue = $("calibTopValue");
  const calibBottomValue = $("calibBottomValue");
  const calibSaved = $("calibSaved");
  const deadBand = $("deadBand");

  const state = {
    band: loadBand(),
    location: null,
    weather: null,
    aqi: null,
    lastWeatherUpdate: null,
    lastAqiUpdate: null,
    dataError: null,
    statusType: "info",
    wakeLockError: false,
    calibrating: false,
    locationPermission: "unknown",
    locationAttemptAt: 0
  };

  const timer = {
    minutes: 25,
    durationMs: 25 * 60 * 1000,
    remainingMs: 25 * 60 * 1000,
    running: false,
    endAt: 0,
    intervalId: null
  };

  let longPressTimer = 0;
  let pressContext = null;
  let statusTimeout = 0;
  let flashTimer = 0;
  let wakeLock = null;
  let audioCtx = null;
  let previousClockDigits = null;
  let dialDrag = null;
  let locationRequestInFlight = false;
  let locationRetryTimer = 0;
  let locationAttempts = 0;

  const shortTimeFmt = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "long" });
  const dateFmt = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric"
  });

  function loadBand() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_BAND };
      const parsed = JSON.parse(raw);
      const top = Number(parsed && parsed.top);
      const bottom = Number(parsed && parsed.bottom);
      if (!Number.isFinite(top) || !Number.isFinite(bottom)) return { ...DEFAULT_BAND };
      const safeTop = clamp(round1(top), MIN_BAND_TOP, MAX_BAND_TOP);
      const safeBottom = clamp(round1(bottom), MIN_BAND_BOTTOM, MAX_BAND_BOTTOM);
      if (safeTop >= safeBottom - MIN_BAND_GAP) {
        const adjustedTop = clamp(safeBottom - MIN_BAND_GAP, MIN_BAND_TOP, MAX_BAND_TOP);
        if (adjustedTop < safeBottom) return { top: adjustedTop, bottom: safeBottom };
        return { ...DEFAULT_BAND };
      }
      return { top: safeTop, bottom: safeBottom };
    } catch (error) {
      return { ...DEFAULT_BAND };
    }
  }

  function saveBand() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.band));
    } catch (error) {
      // Storage can be unavailable in private modes; the dashboard still works.
    }
  }

  function applyBand() {
    document.documentElement.style.setProperty("--band-top", `${state.band.top}%`);
    document.documentElement.style.setProperty("--band-bottom", `${state.band.bottom}%`);
  }

  function pointInBand(clientX, clientY) {
    const rect = app.getBoundingClientRect();
    const top = rect.top + rect.height * (state.band.top / 100);
    const bottom = rect.top + rect.height * (state.band.bottom / 100);
    return clientY >= top && clientY <= bottom;
  }

  function showStatus(message, type = "info", duration = 0) {
    window.clearTimeout(statusTimeout);
    topStatus.textContent = message;
    topStatus.dataset.type = type;
    topStatus.hidden = false;
    if (duration > 0) {
      statusTimeout = window.setTimeout(hideStatus, duration);
    }
  }

  function hideStatus() {
    window.clearTimeout(statusTimeout);
    topStatus.hidden = true;
    topStatus.textContent = "";
    delete topStatus.dataset.type;
  }

  function clearTimerCompleteStatus() {
    if (topStatus.textContent === "Timer complete") hideStatus();
  }

  function refreshStatus() {
    const parts = [];
    let type = "info";

    if (state.location && state.location.fallback && state.location.note) {
      parts.push(state.location.note);
      type = "warn";
    }

    if (state.wakeLockError) {
      parts.push("Screen stay-awake unavailable");
      if (type !== "error") type = "warn";
    }

    if (state.dataError) {
      parts.push(state.dataError);
      if (state.statusType === "error") type = "error";
    }

    if (!parts.length) {
      hideStatus();
      return;
    }

    showStatus(parts.join(" · "), type);
  }

  function announce(message) {
    liveRegion.textContent = "";
    window.setTimeout(() => {
      liveRegion.textContent = message;
    }, 40);
  }

  function updateClock() {
    const now = new Date();
    const hours = String(now.getHours()).padStart(2, "0");
    const minutes = String(now.getMinutes()).padStart(2, "0");
    const seconds = String(now.getSeconds()).padStart(2, "0");
    const digits = [hours[0], hours[1], minutes[0], minutes[1], seconds[0], seconds[1]];

    dayNameEl.textContent = weekdayFmt.format(now);
    fullDateEl.textContent = dateFmt.format(now);

    flipCards.forEach((card, index) => {
      const next = digits[index];
      if (card.dataset.digit === next) return;

      card.querySelector("span").textContent = next;
      card.dataset.digit = next;

      if (previousClockDigits && previousClockDigits[index] !== next) {
        card.classList.remove("is-flipping");
        void card.offsetWidth;
        card.classList.add("is-flipping");
      }
    });

    previousClockDigits = digits;
    flipClockEl.setAttribute(
      "aria-label",
      `Current time ${hours}:${minutes}:${seconds}, ${dayNameEl.textContent}, ${fullDateEl.textContent}`
    );
  }

  function scheduleClockTick() {
    const now = new Date();
    const delay = 1000 - now.getMilliseconds();
    window.setTimeout(() => {
      updateClock();
      scheduleClockTick();
    }, delay);
  }

  function formatTemp(value) {
    return Number.isFinite(value) ? String(Math.round(value)) : "--";
  }

  function formatAqi(value) {
    return Number.isFinite(value) ? String(Math.round(value)) : "--";
  }

  function timeString(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "--:--";
    return shortTimeFmt.format(date);
  }

  const WEATHER_CODES = {
    0: { label: "Clear", icon: "clear" },
    1: { label: "Mostly clear", icon: "mostly" },
    2: { label: "Partly cloudy", icon: "partly" },
    3: { label: "Overcast", icon: "cloud" },
    45: { label: "Fog", icon: "fog" },
    48: { label: "Rime fog", icon: "fog" },
    51: { label: "Light drizzle", icon: "drizzle" },
    53: { label: "Drizzle", icon: "drizzle" },
    55: { label: "Dense drizzle", icon: "drizzle" },
    56: { label: "Freezing drizzle", icon: "drizzle" },
    57: { label: "Freezing drizzle", icon: "drizzle" },
    61: { label: "Light rain", icon: "rain" },
    63: { label: "Rain", icon: "rain" },
    65: { label: "Heavy rain", icon: "rain" },
    66: { label: "Freezing rain", icon: "rain" },
    67: { label: "Freezing rain", icon: "rain" },
    71: { label: "Light snow", icon: "snow" },
    73: { label: "Snow", icon: "snow" },
    75: { label: "Heavy snow", icon: "snow" },
    77: { label: "Snow grains", icon: "snow" },
    80: { label: "Rain showers", icon: "rain" },
    81: { label: "Rain showers", icon: "rain" },
    82: { label: "Violent rain showers", icon: "rain" },
    85: { label: "Snow showers", icon: "snow" },
    86: { label: "Heavy snow showers", icon: "snow" },
    95: { label: "Thunderstorm", icon: "storm" },
    96: { label: "Thunderstorm with hail", icon: "storm" },
    99: { label: "Thunderstorm with hail", icon: "storm" }
  };

  function weatherInfo(code) {
    return WEATHER_CODES[code] || { label: "Unknown", icon: "unknown" };
  }

  function iconSVG(type, isDay) {
    const attrs = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
    let body = "";

    if (type === "clear") {
      body = isDay
        ? '<circle cx="16" cy="16" r="4.4"/><path d="M16 3.4v2.4M16 26.2v2.4M3.4 16h2.4M26.2 16h2.4M6.6 6.6l1.7 1.7M23.7 23.7l1.7 1.7M25.4 6.6l-1.7 1.7M8.3 23.7l-1.7 1.7"/>'
        : '<path d="M18.7 3.6a9.8 9.8 0 1 0 9.7 10.2A7.9 7.9 0 0 1 18.7 3.6Z"/>';
    } else if (type === "mostly") {
      body = isDay
        ? '<circle cx="12.8" cy="12.8" r="3.5"/><path d="M12.8 5.5v1.5M12.8 18.8v1.5M5.5 12.8h1.5M18.8 12.8h1.5M7.9 7.9l1.1 1.1M17.4 17.4l1.1 1.1M18.7 7.9l-1.1 1.1M9.6 17.4l-1.1 1.1"/><path d="M8.4 20.4h11.3a3.8 3.8 0 0 0 .4-7.6 5.5 5.5 0 0 0-10.5-1.1 4.2 4.2 0 0 0 .8 8.7Z"/>'
        : '<path d="M18.2 6.2a7.6 7.6 0 1 0 5.2 12.9A6.3 6.3 0 0 1 18.2 6.2Z"/><path d="M8.4 20.4h11.3a3.8 3.8 0 0 0 .4-7.6 5.5 5.5 0 0 0-10.5-1.1 4.2 4.2 0 0 0 .8 8.7Z"/>';
    } else if (type === "partly") {
      body = isDay
        ? '<circle cx="13.2" cy="12.8" r="3.4"/><path d="M13.2 5.9v1.4M13.2 18.3v1.4M5.9 12.8h1.4M18.9 12.8h1.4M8.5 8.5l1 1M17.5 17.5l1 1M18.6 8.5l-1 1M10.4 17.5l-1 1"/><path d="M9.2 20.7h11.7a3.7 3.7 0 0 0 .4-7.35 5.3 5.3 0 0 0-10.1-1.05 4.1 4.1 0 0 0 .9 8.4Z"/>'
        : '<path d="M18.4 7.3a6.7 6.7 0 1 0 4.7 11.4A5.8 5.8 0 0 1 18.4 7.3Z"/><path d="M9.4 20.7h11.7a3.7 3.7 0 0 0 .4-7.35 5.3 5.3 0 0 0-10.1-1.05 4.1 4.1 0 0 0 .9 8.4Z"/>';
    } else if (type === "cloud") {
      body = '<path d="M8.2 20.3h12.8a4.2 4.2 0 0 0 .4-8.39 6.1 6.1 0 0 0-11.7-1.1 4.9 4.9 0 0 0 .6 9.49Z"/>';
    } else if (type === "fog") {
      body = '<path d="M6.4 12.4h19.2M9 17h14M6.4 21.6h19.2"/>';
    } else if (type === "drizzle" || type === "rain") {
      body = '<path d="M8.2 18.8h12.9a4.1 4.1 0 0 0 .4-8.2 6.1 6.1 0 0 0-11.7-1.1 4.9 4.9 0 0 0 .6 9.3Z"/><path d="M11.4 21.2v2.2M16 21.2v2.2M20.6 21.2v2.2"/>';
    } else if (type === "snow") {
      body = '<path d="M8.2 18.8h12.9a4.1 4.1 0 0 0 .4-8.2 6.1 6.1 0 0 0-11.7-1.1 4.9 4.9 0 0 0 .6 9.3Z"/><path d="M11.4 21.2v2.2M16 21.2v2.2M20.6 21.2v2.2M13.6 23.6l-.8 1.2M18.4 23.6l.8 1.2"/>';
    } else if (type === "storm") {
      body = '<path d="M8.2 17.8h12.9a4.1 4.1 0 0 0 .4-8.2 6.1 6.1 0 0 0-11.7-1.1 4.9 4.9 0 0 0 .6 9.3Z"/><path d="M16.2 19.8 13.3 23.7h2.6l-1 3.1 4.5-4.8h-2.8l1.2-2.1Z"/>';
    } else {
      body = '<path d="M8.2 18.8h12.9a4.1 4.1 0 0 0 .4-8.2 6.1 6.1 0 0 0-11.7-1.1 4.9 4.9 0 0 0 .6 9.3Z"/><path d="M14.7 14.2h4.2M16.8 16.3v3.1"/>';
    }

    return `<svg viewBox="0 0 32 32" aria-hidden="true" ${attrs}>${body}</svg>`;
  }

  function aqiInfo(value) {
    if (!Number.isFinite(value)) return { label: "—", color: "rgba(255,255,255,0.4)" };
    const aqi = Math.round(value);
    if (aqi <= 50) return { label: "Good", color: "#4ade80" };
    if (aqi <= 100) return { label: "Moderate", color: "#facc15" };
    if (aqi <= 150) return { label: "Sensitive", color: "#fb923c" };
    if (aqi <= 200) return { label: "Unhealthy", color: "#f87171" };
    if (aqi <= 300) return { label: "Very unhealthy", color: "#c084fc" };
    return { label: "Hazardous", color: "#fb7185" };
  }

  function renderAqi(value) {
    const info = aqiInfo(value);
    aqiValueEl.textContent = formatAqi(value);
    aqiLabelEl.textContent = info.label;
    aqiValueEl.style.color = info.color;
    aqiLabelEl.style.color = info.color;
  }

  function renderWeather() {
    const place = !state.location
      ? "LOCATING…"
      : state.location.fallback
        ? `${state.location.name} · FALLBACK`
        : "CURRENT LOCATION";
    placeNameEl.textContent = place;
    refreshLocationEl.classList.toggle("is-warning", Boolean(state.location?.fallback));

    const hasWeather = state.weather && Number.isFinite(state.weather.temperature);
    if (!hasWeather) {
      temperatureEl.textContent = "--";
      feelsLikeEl.textContent = "--°";
      conditionEl.textContent = "—";
      conditionIconEl.innerHTML = iconSVG("cloud", true);
      rainChanceEl.textContent = "--%";
      renderAqi(state.aqi);
      updatedAtEl.textContent = "UPDATED --:--";
      return;
    }

    const weather = state.weather;
    const info = weatherInfo(weather.code);
    temperatureEl.textContent = formatTemp(weather.temperature);
    feelsLikeEl.textContent = `${formatTemp(weather.feelsLike)}°`;
    conditionEl.textContent = info.label;
    conditionIconEl.innerHTML = iconSVG(info.icon, weather.isDay);
    rainChanceEl.textContent = Number.isFinite(weather.rainChance)
      ? `${Math.round(weather.rainChance)}%`
      : "--%";
    renderAqi(state.aqi);
    const updated = state.lastWeatherUpdate || state.lastAqiUpdate;
    updatedAtEl.textContent = updated ? `UPDATED ${timeString(updated)}` : "UPDATED --:--";
    updateAccent(weather);
  }

  function updateAccent(weather) {
    const hour = new Date().getHours();
    let color = "#8ab4ff";
    const night = !weather.isDay || hour < 5 || hour >= 21;

    if (night) {
      color = "#8b9dff";
    } else if (weather.code >= 95) {
      color = "#b98cff";
    } else if (weather.code >= 71 && weather.code <= 77) {
      color = "#bfe9ff";
    } else if (weather.code >= 51 && weather.code <= 67) {
      color = "#68b8ff";
    } else if (weather.code === 45 || weather.code === 48) {
      color = "#a9b3ba";
    } else if (weather.code === 3) {
      color = "#9aa7b8";
    } else if (weather.code === 2 || weather.code === 1) {
      color = "#9fc4ff";
    } else if (weather.code === 0) {
      color = "#ffd27a";
    }

    document.documentElement.style.setProperty("--accent", color);
  }

  async function fetchWeather() {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", String(state.location.latitude));
    url.searchParams.set("longitude", String(state.location.longitude));
    url.searchParams.set("current", "temperature_2m,apparent_temperature,weather_code,is_day");
    url.searchParams.set("daily", "weather_code,precipitation_probability_max");
    url.searchParams.set("timezone", "auto");
    url.searchParams.set("forecast_days", "1");

    const response = await fetch(url.toString(), { cache: "no-store" });
    if (!response.ok) throw new Error(`Weather HTTP ${response.status}`);
    const data = await response.json();
    const current = data.current;
    if (!current || !Number.isFinite(current.temperature_2m)) {
      throw new Error("Weather data incomplete");
    }

    return {
      temperature: current.temperature_2m,
      feelsLike: Number.isFinite(current.apparent_temperature)
        ? current.apparent_temperature
        : current.temperature_2m,
      code: Number(current.weather_code),
      isDay: current.is_day === 1,
      rainChance: Number.isFinite(data.daily?.precipitation_probability_max?.[0])
        ? data.daily.precipitation_probability_max[0]
        : null
    };
  }

  async function fetchAQI() {
    const url = new URL("https://air-quality-api.open-meteo.com/v1/air-quality");
    url.searchParams.set("latitude", String(state.location.latitude));
    url.searchParams.set("longitude", String(state.location.longitude));
    url.searchParams.set("current", "us_aqi");
    url.searchParams.set("timezone", "auto");

    const response = await fetch(url.toString(), { cache: "no-store" });
    if (!response.ok) throw new Error(`AQI HTTP ${response.status}`);
    const data = await response.json();
    const value = data.current && data.current.us_aqi;
    if (!Number.isFinite(value)) throw new Error("AQI data incomplete");
    return value;
  }

  async function loadAll() {
    if (!state.location) return;

    showStatus("Updating weather…", "info");

    const [weatherResult, aqiResult] = await Promise.all([
      fetchWeather().then(
        (data) => ({ ok: true, data }),
        (error) => ({ ok: false, error })
      ),
      fetchAQI().then(
        (data) => ({ ok: true, data }),
        (error) => ({ ok: false, error })
      )
    ]);

    if (weatherResult.ok) {
      state.weather = weatherResult.data;
      state.lastWeatherUpdate = new Date();
    }
    if (aqiResult.ok) {
      state.aqi = aqiResult.data;
      state.lastAqiUpdate = new Date();
    }

    const failures = [];
    if (!weatherResult.ok) failures.push("Weather update failed");
    if (!aqiResult.ok) failures.push("AQI update failed");

    const last = state.lastWeatherUpdate || state.lastAqiUpdate;
    if (failures.length) {
      state.dataError = `${failures.join(" · ")}${last ? ` · showing ${timeString(last)}` : " · no data yet"}`;
      state.statusType = weatherResult.ok ? "warn" : "error";
    } else {
      state.dataError = null;
      state.statusType = "info";
    }

    renderWeather();
    refreshStatus();
  }

  async function getGeolocationPermission() {
    try {
      if (!navigator.permissions || !navigator.permissions.query) return "unknown";
      const status = await navigator.permissions.query({ name: "geolocation" });
      return status.state;
    } catch (error) {
      return "unknown";
    }
  }

  function getPosition() {
    return new Promise((resolve) => {
      let settled = false;
      let watchdog = 0;

      const finish = (nextLocation) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(watchdog);
        resolve(nextLocation);
      };

      // Geolocation requires a secure context. On plain HTTP LAN addresses the
      // browser intentionally withholds it, so say so instead of hanging.
      if (!window.isSecureContext) {
        finish({
          ...FALLBACK_LOCATION,
          fallback: true,
          note: "Location requires HTTPS"
        });
        return;
      }

      if (!navigator.geolocation) {
        finish({
          ...FALLBACK_LOCATION,
          fallback: true,
          note: "Geolocation unavailable"
        });
        return;
      }

      // Some phones leave the permission prompt open and never invoke either
      // callback. Give the fix a fair chance, then fall back so the dashboard
      // still shows weather instead of freezing.
      watchdog = window.setTimeout(() => {
        finish({
          ...FALLBACK_LOCATION,
          fallback: true,
          note: "Location timed out · tap ↻ to retry"
        });
      }, 6000);

      try {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            finish({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              fallback: false,
              note: ""
            });
          },
          (error) => {
            const note =
              error.code === 1
                ? "Location blocked · check browser settings"
                : error.code === 2
                  ? "Location unavailable · tap ↻ to retry"
                  : error.code === 3
                    ? "Location timed out · tap ↻ to retry"
                    : "Location unavailable · tap ↻ to retry";
            finish({
              ...FALLBACK_LOCATION,
              fallback: true,
              note
            });
          },
          {
            enableHighAccuracy: true,
            timeout: 6000,
            maximumAge: 0
          }
        );
      } catch (error) {
        finish({
          ...FALLBACK_LOCATION,
          fallback: true,
          note: "Location unavailable · tap ↻ to retry"
        });
      }
    });
  }

  async function requestLocation({ autoRetry = false } = {}) {
    if (locationRequestInFlight) return false;

    locationRequestInFlight = true;
    window.clearTimeout(locationRetryTimer);
    state.locationAttemptAt = Date.now();
    showStatus("Updating location…", "info");

    const next = await getPosition();
    locationRequestInFlight = false;
    state.location = next;
    renderWeather();

    if (!next.fallback) {
      state.locationPermission = "granted";
      locationAttempts = 0;
      await loadAll();
      return true;
    }

    const permission = await getGeolocationPermission();
    state.locationPermission = permission;

    const canAutoRetry = autoRetry && locationAttempts < 2 && permission !== "denied";
    if (canAutoRetry) {
      locationAttempts += 1;
      locationRetryTimer = window.setTimeout(() => {
        if (state.location === next) requestLocation({ autoRetry: true });
      }, 1200);
      return false;
    }

    refreshStatus();
    await loadAll();
    return false;
  }

  async function watchGeolocationPermission() {
    try {
      if (!navigator.permissions || !navigator.permissions.query) return;
      const status = await navigator.permissions.query({ name: "geolocation" });

      const onChange = () => {
        if (status.state === "granted" && state.location?.fallback) {
          requestLocation({ autoRetry: false });
        }
      };

      if ("onchange" in status) {
        status.onchange = onChange;
      } else if (typeof status.addEventListener === "function") {
        status.addEventListener("change", onChange);
      }
      if (status.state === "granted" && state.location?.fallback) {
        requestLocation({ autoRetry: false });
      }
    } catch (error) {
      // The Permissions API is optional; the refresh button still works.
    }
  }

  function formatDuration(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function renderTimer() {
    timeLeftEl.textContent = formatDuration(timer.remainingMs);

    const canResume = !timer.running && timer.remainingMs > 0 && timer.remainingMs < timer.durationMs;
    startPauseEl.textContent = timer.running ? "PAUSE" : canResume ? "RESUME" : "START";
    startPauseEl.classList.toggle("is-running", timer.running);

    updateDial();
  }

  function updateDial() {
    if (!dialTicks || !timerSelector) return;
    const angle = ((timer.minutes - 1) / 59) * 360;
    dialTicks.style.transform = `rotate(${angle}deg)`;
    timerSelector.setAttribute("aria-valuenow", String(timer.minutes));
    timerSelector.setAttribute("aria-valuetext", `${timer.minutes} minute${timer.minutes === 1 ? "" : "s"}`);
  }

  function pointerAngle(event) {
    const rect = timerSelector.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = event.clientX - cx;
    const dy = event.clientY - cy;
    return (Math.atan2(dx, -dy) * 180) / Math.PI;
  }

  function normalizeAngle(angle) {
    return ((angle + 360) % 360 + 360) % 360;
  }

  function angleDelta(from, to) {
    let delta = normalizeAngle(to) - normalizeAngle(from);
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    return delta;
  }

  function startDialDrag(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (timerSelector.setPointerCapture) {
      try {
        timerSelector.setPointerCapture(event.pointerId);
      } catch (error) {
        // Pointer capture is optional.
      }
    }
    dialDrag = {
      id: event.pointerId,
      startAngle: pointerAngle(event),
      startMinutes: timer.minutes
    };
  }

  function moveDialDrag(event) {
    if (!dialDrag || event.pointerId !== dialDrag.id) return;
    const delta = angleDelta(dialDrag.startAngle, pointerAngle(event));
    const nextMinutes = clamp(
      Math.round(dialDrag.startMinutes + (delta * 59) / 360),
      1,
      59
    );
    if (nextMinutes !== timer.minutes) setMinutes(nextMinutes);
  }

  function endDialDrag(event) {
    if (!dialDrag || event.pointerId !== dialDrag.id) return;
    try {
      timerSelector.releasePointerCapture(event.pointerId);
    } catch (error) {
      // Ignore if the browser already released it.
    }
    dialDrag = null;
  }

  function stopTimerInterval() {
    if (timer.intervalId) {
      window.clearInterval(timer.intervalId);
      timer.intervalId = null;
    }
  }

  function ensureAudio() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      try {
        audioCtx = new Ctx();
      } catch (error) {
        return null;
      }
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playChime() {
    const ctx = ensureAudio();
    if (!ctx) return;

    const now = ctx.currentTime;
    [880, 1108.73, 1318.51].forEach((frequency, index) => {
      const start = now + index * 0.18;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.11, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.6);
    });
  }

  function flashBottomZone() {
    bottomZone.classList.remove("is-flashing");
    // Force a restart if the timer finishes twice quickly.
    void bottomZone.offsetWidth;
    bottomZone.classList.add("is-flashing");
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      bottomZone.classList.remove("is-flashing");
    }, 3200);
  }

  function onTimerEnd() {
    timer.running = false;
    timer.remainingMs = 0;
    stopTimerInterval();
    renderTimer();
    playChime();
    flashBottomZone();
    showStatus("Timer complete", "warn");
    announce("Countdown finished");
  }

  function startTimer() {
    clearTimerCompleteStatus();
    if (timer.remainingMs <= 0) {
      timer.durationMs = timer.minutes * 60 * 1000;
      timer.remainingMs = timer.durationMs;
    }
    if (timer.remainingMs <= 0) return;

    ensureAudio();
    timer.running = true;
    timer.endAt = Date.now() + timer.remainingMs;
    stopTimerInterval();
    timer.intervalId = window.setInterval(tickTimer, 250);
    renderTimer();
  }

  function pauseTimer() {
    if (!timer.running) return;
    timer.remainingMs = Math.max(0, timer.endAt - Date.now());
    timer.running = false;
    stopTimerInterval();
    renderTimer();
  }

  function toggleTimer() {
    if (timer.running) pauseTimer();
    else startTimer();
  }

  function resetTimer() {
    clearTimerCompleteStatus();
    timer.running = false;
    stopTimerInterval();
    timer.remainingMs = timer.durationMs;
    renderTimer();
  }

  function setMinutes(minutes) {
    clearTimerCompleteStatus();
    if (!Number.isFinite(minutes)) return;
    timer.running = false;
    stopTimerInterval();
    timer.minutes = clamp(Math.round(minutes), 1, 59);
    timer.durationMs = timer.minutes * 60 * 1000;
    timer.remainingMs = timer.durationMs;
    renderTimer();
  }

  function adjustTime(deltaMinutes) {
    clearTimerCompleteStatus();
    const delta = deltaMinutes * 60 * 1000;
    const minMs = 60 * 1000;
    const maxMs = 59 * 60 * 1000;

    if (timer.running) {
      timer.remainingMs = clamp(timer.remainingMs + delta, minMs, maxMs);
      timer.durationMs = Math.max(timer.durationMs, timer.remainingMs);
      timer.endAt = Date.now() + timer.remainingMs;
    } else if (timer.remainingMs > 0 && timer.remainingMs < timer.durationMs) {
      // Paused: adjust the remaining time and make it the new base duration.
      timer.remainingMs = clamp(timer.remainingMs + delta, minMs, maxMs);
      timer.durationMs = timer.remainingMs;
    } else {
      // Ready or finished: adjust the full duration.
      timer.durationMs = clamp(timer.durationMs + delta, minMs, maxMs);
      timer.remainingMs = timer.durationMs;
    }

    timer.minutes = Math.max(1, Math.round(timer.durationMs / 60000));
    renderTimer();
  }

  function tickTimer() {
    const remaining = Math.max(0, timer.endAt - Date.now());
    timer.remainingMs = remaining;
    if (remaining <= 0) {
      onTimerEnd();
      return;
    }
    renderTimer();
  }

  function syncTimer() {
    if (!timer.running) return;
    const remaining = Math.max(0, timer.endAt - Date.now());
    timer.remainingMs = remaining;
    if (remaining <= 0) {
      onTimerEnd();
    } else {
      renderTimer();
    }
  }

  function updateCalibrationReadouts() {
    calibTopValue.textContent = state.band.top.toFixed(1);
    calibBottomValue.textContent = state.band.bottom.toFixed(1);
    calibSaved.textContent = "AUTO-SAVED";
  }

  function fitCalibrationPanels() {
    [calibTop, calibBottom].forEach((panel) => {
      if (panel.hidden) return;
      const inner = panel.querySelector(".calib-inner");
      if (!inner) return;

      const width = panel.clientWidth;
      const height = panel.clientHeight;
      if (!width || !height) return;

      const style = window.getComputedStyle(inner);
      const availableWidth = width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const availableHeight = height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const contentWidth = inner.scrollWidth;
      const contentHeight = inner.scrollHeight;
      const scale = Math.min(
        1,
        availableWidth / contentWidth,
        availableHeight / contentHeight
      );

      inner.style.transform = scale < 0.999 ? `scale(${scale})` : "";
    });
  }

  function openCalibration() {
    if (state.calibrating) return;
    state.calibrating = true;
    document.body.classList.add("calibrating");
    calibTop.hidden = false;
    calibBottom.hidden = false;
    updateCalibrationReadouts();
    window.requestAnimationFrame(() => {
      fitCalibrationPanels();
      window.setTimeout(fitCalibrationPanels, 80);
    });
    announce("Calibration mode. Use the plus and minus buttons to move the band edges.");
  }

  function closeCalibration() {
    if (!state.calibrating) return;
    state.calibrating = false;
    document.body.classList.remove("calibrating");
    calibTop.hidden = true;
    calibBottom.hidden = true;
    announce("Calibration closed.");
  }

  function adjustBand(edge, direction) {
    const step = 0.5;
    let top = state.band.top;
    let bottom = state.band.bottom;

    if (edge === "top") {
      top = round1(top - direction * step);
      top = clamp(top, MIN_BAND_TOP, Math.min(MAX_BAND_TOP, round1(bottom - MIN_BAND_GAP)));
    } else {
      bottom = round1(bottom + direction * step);
      bottom = clamp(bottom, Math.max(MIN_BAND_BOTTOM, round1(top + MIN_BAND_GAP)), MAX_BAND_BOTTOM);
    }

    state.band = { top, bottom };
    saveBand();
    applyBand();
    updateCalibrationReadouts();
    fitCalibrationPanels();
    announce(`Top edge ${top.toFixed(1)} percent. Bottom edge ${bottom.toFixed(1)} percent.`);
  }

  function swapBand() {
    const top = round1(100 - state.band.bottom);
    const bottom = round1(100 - state.band.top);
    const safeTop = clamp(top, MIN_BAND_TOP, MAX_BAND_TOP);
    const safeBottom = clamp(bottom, MIN_BAND_BOTTOM, MAX_BAND_BOTTOM);
    const finalTop = safeTop >= safeBottom - MIN_BAND_GAP
      ? clamp(safeBottom - MIN_BAND_GAP, MIN_BAND_TOP, MAX_BAND_TOP)
      : safeTop;
    state.band = {
      top: finalTop < safeBottom ? finalTop : DEFAULT_BAND.top,
      bottom: finalTop < safeBottom ? safeBottom : DEFAULT_BAND.bottom
    };
    saveBand();
    applyBand();
    updateCalibrationReadouts();
    fitCalibrationPanels();
    announce(`Band swapped. Top edge ${state.band.top.toFixed(1)} percent, bottom edge ${state.band.bottom.toFixed(1)} percent.`);
  }

  function resetBand() {
    state.band = { ...DEFAULT_BAND };
    saveBand();
    applyBand();
    updateCalibrationReadouts();
    fitCalibrationPanels();
    announce("Band reset to 43 percent and 64 percent.");
  }

  function cancelLongPress() {
    window.clearTimeout(longPressTimer);
    longPressTimer = 0;
    pressContext = null;
  }

  function handlePointerDown(event) {
    if (state.calibrating) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.target.closest("button, a, input, select, textarea, .timer-selector, [data-no-calib]")) return;
    if (pointInBand(event.clientX, event.clientY)) return;

    pressContext = { id: event.pointerId, x: event.clientX, y: event.clientY };
    longPressTimer = window.setTimeout(() => {
      longPressTimer = 0;
      pressContext = null;
      openCalibration();
    }, LONG_PRESS_MS);

    try {
      app.setPointerCapture(event.pointerId);
    } catch (error) {
      // Pointer capture is a progressive enhancement.
    }
  }

  function handlePointerMove(event) {
    if (!pressContext || event.pointerId !== pressContext.id) return;
    if (Math.hypot(event.clientX - pressContext.x, event.clientY - pressContext.y) > 12) {
      cancelLongPress();
      return;
    }
    if (pointInBand(event.clientX, event.clientY)) cancelLongPress();
  }

  function handlePointerUp(event) {
    if (!pressContext || event.pointerId !== pressContext.id) return;
    cancelLongPress();
    try {
      app.releasePointerCapture(event.pointerId);
    } catch (error) {
      // Ignore if the browser already released it.
    }
  }

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen({ navigationUI: "hide" });
        if (screen.orientation && screen.orientation.lock) {
          try {
            await screen.orientation.lock("landscape");
          } catch (error) {
            // Orientation lock is optional on some browsers.
          }
        }
      } else {
        await document.exitFullscreen();
      }
    } catch (error) {
      showStatus("Full screen unavailable", "warn");
    }
  }

  async function requestWakeLock() {
    if (!("wakeLock" in navigator)) {
      state.wakeLockError = true;
      refreshStatus();
      return;
    }

    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
        if (document.visibilityState === "visible") requestWakeLock();
      });
    } catch (error) {
      wakeLock = null;
      state.wakeLockError = true;
      refreshStatus();
    }
  }

  function bindEvents() {
    app.addEventListener("pointerdown", handlePointerDown);
    app.addEventListener("pointermove", handlePointerMove);
    app.addEventListener("pointerup", handlePointerUp);
    app.addEventListener("pointercancel", handlePointerUp);
    app.addEventListener("click", (event) => {
      if (state.calibrating) {
        if (!event.target.closest(".calib-panel")) closeCalibration();
        return;
      }
      if (event.target.closest("button, a, input, select, textarea, .timer-selector")) return;
      if (pointInBand(event.clientX, event.clientY)) return;
      toggleFullscreen();
    });
    app.addEventListener("contextmenu", (event) => {
      if (event.target.closest("#app")) event.preventDefault();
    });

    document.querySelectorAll(".stepper button").forEach((button) => {
      button.addEventListener("click", () => {
        adjustBand(button.dataset.edge, Number(button.dataset.dir));
      });
    });

    $("swapBand").addEventListener("click", swapBand);
    $("resetBand").addEventListener("click", resetBand);
    $("doneCalibration").addEventListener("click", closeCalibration);

    startPauseEl.addEventListener("click", toggleTimer);
    resetTimerEl.addEventListener("click", resetTimer);
    minusMinEl.addEventListener("click", () => adjustTime(-1));
    refreshLocationEl.addEventListener("click", () => requestLocation({ autoRetry: false }));

    timerSelector.addEventListener("pointerdown", startDialDrag);
    timerSelector.addEventListener("pointermove", moveDialDrag);
    timerSelector.addEventListener("pointerup", endDialDrag);
    timerSelector.addEventListener("pointercancel", endDialDrag);
    timerSelector.addEventListener("keydown", (event) => {
      let nextMinutes = null;
      if (event.key === "ArrowRight" || event.key === "ArrowUp") nextMinutes = timer.minutes + 1;
      else if (event.key === "ArrowLeft" || event.key === "ArrowDown") nextMinutes = timer.minutes - 1;
      else if (event.key === "PageUp") nextMinutes = timer.minutes + 5;
      else if (event.key === "PageDown") nextMinutes = timer.minutes - 5;
      else if (event.key === "Home") nextMinutes = 1;
      else if (event.key === "End") nextMinutes = 59;
      if (nextMinutes === null) return;
      event.preventDefault();
      setMinutes(nextMinutes);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      requestWakeLock();
      syncTimer();
      updateClock();

      if (state.location?.fallback && Date.now() - state.locationAttemptAt > 10000) {
        getGeolocationPermission().then((permission) => {
          if (permission !== "denied") requestLocation({ autoRetry: false });
        });
        return;
      }

      const last = state.lastWeatherUpdate || state.lastAqiUpdate;
      if (last && Date.now() - last.getTime() > REFRESH_MS) loadAll();
    });

    window.addEventListener("resize", fitCalibrationPanels);
    window.addEventListener("orientationchange", () => {
      window.setTimeout(fitCalibrationPanels, 120);
    });

    if ("ResizeObserver" in window) {
      const observer = new ResizeObserver(() => fitCalibrationPanels());
      observer.observe(calibTop);
      observer.observe(calibBottom);
    }

    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch((error) => {
          console.warn("Service worker registration failed", error);
        });
      });
    }
  }

  async function init() {
    applyBand();
    updateClock();
    renderWeather();
    renderTimer();
    bindEvents();

    scheduleClockTick();
    window.setInterval(() => {
      if (document.visibilityState === "visible") loadAll();
    }, REFRESH_MS);

    await requestWakeLock();
    await watchGeolocationPermission();
    await requestLocation({ autoRetry: true });
  }

  init();
})();
