/**
 * Commute routing / geocoding providers (TomTom default, Google optional).
 * Never log API keys.
 */

const DEFAULT_PROVIDER = "tomtom";
const MAX_RETRIES = 2;
const RETRY_BASE_MS = 400;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function providerName(env = process.env) {
  const raw = String(env.COMMUTE_PROVIDER || DEFAULT_PROVIDER)
    .trim()
    .toLowerCase();
  if (raw === "google" || raw === "google_maps" || raw === "google-maps") return "google";
  return "tomtom";
}

function tomtomKey(env = process.env) {
  const key = String(env.TOMTOM_API_KEY || "").trim();
  return key || null;
}

function googleKey(env = process.env) {
  const key = String(env.GOOGLE_MAPS_API_KEY || env.GOOGLE_API_KEY || "").trim();
  return key || null;
}

function isConfigured(env = process.env) {
  const name = providerName(env);
  if (name === "google") return Boolean(googleKey(env));
  return Boolean(tomtomKey(env));
}

function missingKeyMessage(env = process.env) {
  const name = providerName(env);
  if (name === "google") {
    return "Add GOOGLE_MAPS_API_KEY in Coolify (COMMUTE_PROVIDER=google), then redeploy.";
  }
  return "Add TOMTOM_API_KEY in Coolify (or set COMMUTE_PROVIDER=google with GOOGLE_MAPS_API_KEY), then redeploy.";
}

function redactUrl(url) {
  try {
    const u = new URL(String(url));
    if (u.searchParams.has("key")) u.searchParams.set("key", "REDACTED");
    return u.toString();
  } catch {
    return "[url]";
  }
}

async function fetchWithRetry(fetchFn, url, options = {}, { retries = MAX_RETRIES } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetchFn(url, options);
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
        lastErr.status = res.status;
        if (attempt < retries) {
          await sleep(RETRY_BASE_MS * 2 ** attempt);
          continue;
        }
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(RETRY_BASE_MS * 2 ** attempt);
        continue;
      }
    }
  }
  throw lastErr || new Error("fetch failed");
}

function toFiniteNumber(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeCoords(lat, lng) {
  const a = toFiniteNumber(lat);
  const b = toFiniteNumber(lng);
  if (a == null || b == null) return null;
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lng: b };
}

/* -------------------- TomTom -------------------- */

async function tomtomGeocode(address, { apiKey, fetchFn = fetch } = {}) {
  const query = String(address || "").trim();
  if (!query || !apiKey) return null;
  const url = new URL(`https://api.tomtom.com/search/2/geocode/${encodeURIComponent(query)}.json`);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("limit", "1");
  const res = await fetchWithRetry(fetchFn, url.toString(), {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    const err = new Error(`TomTom geocode HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const pos = data?.results?.[0]?.position;
  return normalizeCoords(pos?.lat, pos?.lon ?? pos?.lng);
}

async function tomtomCalculateRoute(origin, destination, { apiKey, departAt, fetchFn = fetch } = {}) {
  const path = `${origin.lat},${origin.lng}:${destination.lat},${destination.lng}`;
  const url = new URL(`https://api.tomtom.com/routing/1/calculateRoute/${path}/json`);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("traffic", "true");
  url.searchParams.set("travelMode", "car");
  url.searchParams.set("routeType", "fastest");
  if (departAt) url.searchParams.set("departAt", departAt === "now" ? new Date().toISOString() : String(departAt));

  const res = await fetchWithRetry(fetchFn, url.toString(), {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`TomTom route HTTP ${res.status}`);
    err.status = res.status;
    err.body = body.slice(0, 200);
    throw err;
  }
  const data = await res.json();
  const summary = data?.routes?.[0]?.summary;
  if (!summary) {
    const err = new Error("TomTom route missing summary");
    err.code = "NO_ROUTE";
    throw err;
  }
  const durationSeconds = toFiniteNumber(summary.travelTimeInSeconds);
  const delay = toFiniteNumber(summary.trafficDelayInSeconds) || 0;
  const typical =
    durationSeconds != null ? Math.max(0, durationSeconds - delay) : toFiniteNumber(summary.historicTrafficTravelTimeInSeconds);
  return {
    durationSeconds,
    durationTypicalSeconds: typical,
    distanceMeters: toFiniteNumber(summary.lengthInMeters),
    provider: "tomtom",
  };
}

/**
 * TomTom Matrix Routing v2. Falls back to per-pair calculateRoute on failure.
 */
async function tomtomRouteMatrix(pairs, { apiKey, departAt, fetchFn = fetch } = {}) {
  if (!pairs.length) return [];

  const origins = [];
  const destinations = [];
  const originIndex = new Map();
  const destIndex = new Map();

  function keyOf(point) {
    return `${point.lat},${point.lng}`;
  }

  for (const pair of pairs) {
    const ok = keyOf(pair.origin);
    const dk = keyOf(pair.destination);
    if (!originIndex.has(ok)) {
      originIndex.set(ok, origins.length);
      origins.push({ point: { latitude: pair.origin.lat, longitude: pair.origin.lng } });
    }
    if (!destIndex.has(dk)) {
      destIndex.set(dk, destinations.length);
      destinations.push({ point: { latitude: pair.destination.lat, longitude: pair.destination.lng } });
    }
  }

  const url = new URL("https://api.tomtom.com/routing/matrix/2");
  url.searchParams.set("key", apiKey);

  const body = {
    origins,
    destinations,
    options: {
      departAt: departAt && departAt !== "now" ? String(departAt) : new Date().toISOString(),
      traffic: "live",
      travelMode: "car",
      routeType: "fastest",
    },
  };

  try {
    const res = await fetchWithRetry(fetchFn, url.toString(), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw Object.assign(new Error(`TomTom matrix HTTP ${res.status}`), { status: res.status });
    const data = await res.json();
    const cells = Array.isArray(data?.data) ? data.data : Array.isArray(data?.matrix) ? data.matrix.flat() : [];

    const byIndex = new Map();
    for (const cell of cells) {
      const oi = toFiniteNumber(cell.originIndex ?? cell.rowIndex);
      const di = toFiniteNumber(cell.destinationIndex ?? cell.columnIndex);
      if (oi == null || di == null) continue;
      const summary = cell.routeSummary || cell.summary || cell;
      const durationSeconds = toFiniteNumber(summary.travelTimeInSeconds ?? summary.durationInSeconds);
      const delay = toFiniteNumber(summary.trafficDelayInSeconds) || 0;
      byIndex.set(`${oi}:${di}`, {
        durationSeconds,
        durationTypicalSeconds:
          durationSeconds != null ? Math.max(0, durationSeconds - delay) : null,
        distanceMeters: toFiniteNumber(summary.lengthInMeters ?? summary.distanceMeters),
        provider: "tomtom",
        error: cell.statusCode && cell.statusCode >= 400 ? `status ${cell.statusCode}` : null,
      });
    }

    return pairs.map((pair) => {
      const oi = originIndex.get(keyOf(pair.origin));
      const di = destIndex.get(keyOf(pair.destination));
      const hit = byIndex.get(`${oi}:${di}`);
      if (!hit || hit.durationSeconds == null) {
        return { id: pair.id, error: hit?.error || "no_matrix_result", provider: "tomtom" };
      }
      return { id: pair.id, ...hit };
    });
  } catch {
    // Fall back to individual routes (still batched with limited concurrency).
    return tomtomRoutesSequential(pairs, { apiKey, departAt, fetchFn });
  }
}

async function tomtomRoutesSequential(pairs, { apiKey, departAt, fetchFn = fetch, concurrency = 4 } = {}) {
  const results = new Array(pairs.length);
  let cursor = 0;

  async function worker() {
    while (cursor < pairs.length) {
      const index = cursor;
      cursor += 1;
      const pair = pairs[index];
      try {
        const route = await tomtomCalculateRoute(pair.origin, pair.destination, {
          apiKey,
          departAt,
          fetchFn,
        });
        results[index] = { id: pair.id, ...route };
      } catch (err) {
        results[index] = {
          id: pair.id,
          provider: "tomtom",
          error: err.message || "route_failed",
        };
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, pairs.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/* -------------------- Google -------------------- */

async function googleGeocode(address, { apiKey, fetchFn = fetch } = {}) {
  const query = String(address || "").trim();
  if (!query || !apiKey) return null;
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", query);
  url.searchParams.set("key", apiKey);
  const res = await fetchWithRetry(fetchFn, url.toString(), {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    const err = new Error(`Google geocode HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  if (data.status && data.status !== "OK" && data.status !== "ZERO_RESULTS") {
    const err = new Error(`Google geocode ${data.status}`);
    err.code = data.status;
    throw err;
  }
  const loc = data?.results?.[0]?.geometry?.location;
  return normalizeCoords(loc?.lat, loc?.lng);
}

async function googleRouteMatrix(pairs, { apiKey, departAt, fetchFn = fetch } = {}) {
  if (!pairs.length) return [];

  const origins = [];
  const destinations = [];
  const originIndex = new Map();
  const destIndex = new Map();

  function keyOf(point) {
    return `${point.lat},${point.lng}`;
  }

  for (const pair of pairs) {
    const ok = keyOf(pair.origin);
    const dk = keyOf(pair.destination);
    if (!originIndex.has(ok)) {
      originIndex.set(ok, origins.length);
      origins.push({
        waypoint: { location: { latLng: { latitude: pair.origin.lat, longitude: pair.origin.lng } } },
      });
    }
    if (!destIndex.has(dk)) {
      destIndex.set(dk, destinations.length);
      destinations.push({
        waypoint: {
          location: { latLng: { latitude: pair.destination.lat, longitude: pair.destination.lng } },
        },
      });
    }
  }

  const url = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
  const body = {
    origins,
    destinations,
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_AWARE",
  };
  if (departAt && departAt !== "now") {
    body.departureTime = String(departAt);
  } else {
    body.departureTime = new Date().toISOString();
  }

  const res = await fetchWithRetry(fetchFn, url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask":
        "originIndex,destinationIndex,duration,staticDuration,distanceMeters,status,condition",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`Google matrix HTTP ${res.status}`);
    err.status = res.status;
    err.body = text.slice(0, 200);
    throw err;
  }

  // computeRouteMatrix returns a JSON array (or NDJSON). Support both.
  const text = await res.text();
  let cells;
  try {
    const parsed = JSON.parse(text);
    cells = Array.isArray(parsed) ? parsed : parsed?.routes || [];
  } catch {
    cells = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  const byIndex = new Map();
  for (const cell of cells) {
    const oi = toFiniteNumber(cell.originIndex);
    const di = toFiniteNumber(cell.destinationIndex);
    if (oi == null || di == null) continue;
    const durationRaw = cell.duration;
    const staticRaw = cell.staticDuration;
    const parseDur = (raw) => {
      if (raw == null) return null;
      if (typeof raw === "number") return raw;
      const m = String(raw).match(/^(\d+(?:\.\d+)?)s$/);
      return m ? Number(m[1]) : toFiniteNumber(raw);
    };
    byIndex.set(`${oi}:${di}`, {
      durationSeconds: parseDur(durationRaw),
      durationTypicalSeconds: parseDur(staticRaw),
      distanceMeters: toFiniteNumber(cell.distanceMeters),
      provider: "google",
      error:
        cell.condition && cell.condition !== "ROUTE_EXISTS"
          ? String(cell.condition)
          : cell.status?.message || null,
    });
  }

  return pairs.map((pair) => {
    const oi = originIndex.get(keyOf(pair.origin));
    const di = destIndex.get(keyOf(pair.destination));
    const hit = byIndex.get(`${oi}:${di}`);
    if (!hit || hit.durationSeconds == null) {
      return { id: pair.id, error: hit?.error || "no_matrix_result", provider: "google" };
    }
    return { id: pair.id, ...hit };
  });
}

/* -------------------- Factory -------------------- */

function createProvider({
  env = process.env,
  fetchFn = fetch,
  name = providerName(env),
} = {}) {
  const resolved = name === "google" ? "google" : "tomtom";
  const apiKey = resolved === "google" ? googleKey(env) : tomtomKey(env);

  return {
    name: resolved,
    apiKeyConfigured: Boolean(apiKey),
    isConfigured() {
      return Boolean(apiKey);
    },
    missingKeyMessage() {
      return missingKeyMessage({ ...env, COMMUTE_PROVIDER: resolved });
    },
    async geocode(address) {
      if (!apiKey) return null;
      if (resolved === "google") return googleGeocode(address, { apiKey, fetchFn });
      return tomtomGeocode(address, { apiKey, fetchFn });
    },
    /**
     * @param {Array<{id:string, origin:{lat:number,lng:number}, destination:{lat:number,lng:number}}>} pairs
     * @param {{departAt?: string}} options
     */
    async routeMatrix(pairs, options = {}) {
      if (!apiKey) {
        return (pairs || []).map((pair) => ({
          id: pair.id,
          error: "api_key_missing",
          provider: resolved,
        }));
      }
      const list = Array.isArray(pairs) ? pairs : [];
      if (resolved === "google") {
        return googleRouteMatrix(list, { apiKey, departAt: options.departAt, fetchFn });
      }
      return tomtomRouteMatrix(list, { apiKey, departAt: options.departAt, fetchFn });
    },
  };
}

function getProvider(options = {}) {
  return createProvider(options);
}

module.exports = {
  DEFAULT_PROVIDER,
  providerName,
  tomtomKey,
  googleKey,
  isConfigured,
  missingKeyMessage,
  redactUrl,
  fetchWithRetry,
  createProvider,
  getProvider,
  // Exported for unit tests
  tomtomGeocode,
  tomtomCalculateRoute,
  tomtomRouteMatrix,
  googleGeocode,
  googleRouteMatrix,
};
