const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const { isSoldStatus } = require("./graveyard");
const { resolveHouses, coordsFromHouse } = require("./houses");
const { loadInterest, interestStatus } = require("./interest");
const {
  DEFAULT_TIMEZONE,
  DEFAULT_INTERVAL_MINUTES,
  DEFAULT_WINDOWS,
  DIRECTIONS,
  normalizeIntervalMinutes,
  normalizeWindows,
  normalizeDirection,
  allSlotsForSettings,
  currentSlot,
  getZonedParts,
  parseHHMM,
} = require("./commute-slots");
const { summarizeDurations, groupStats, secondsToMinutes } = require("./commute-stats");
const {
  getProvider,
  isConfigured,
  missingKeyMessage,
  providerName,
} = require("./commute-provider");

const DEFAULT_DB_PATH = path.join(__dirname, "..", "data", "survey.db");

let db = null;
let openedPath = null;
let missingKeyLogged = false;
let sampleNowLastAt = 0;
const SAMPLE_NOW_COOLDOWN_MS = 60_000;
const firedSlots = new Set();

function getCommuteDbPath(env = process.env) {
  if (env.HOUSES_DB_PATH && String(env.HOUSES_DB_PATH).trim()) {
    return path.resolve(String(env.HOUSES_DB_PATH).trim());
  }
  if (env.SURVEY_DB_PATH && String(env.SURVEY_DB_PATH).trim()) {
    return path.resolve(String(env.SURVEY_DB_PATH).trim());
  }
  return DEFAULT_DB_PATH;
}

function nowIso() {
  return new Date().toISOString();
}

function newId() {
  return crypto.randomUUID();
}

function parseJson(text, fallback) {
  if (text == null || text === "") return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function tableColumns(database, tableName) {
  return database.prepare(`PRAGMA table_info(${tableName})`).all().map((row) => row.name);
}

function ensureSchema(database) {
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS commute_locations (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      lat REAL,
      lng REAL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS commute_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      settings_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS commute_samples (
      id TEXT PRIMARY KEY,
      house_slug TEXT NOT NULL,
      house_address TEXT NOT NULL DEFAULT '',
      location_id TEXT NOT NULL,
      location_label TEXT NOT NULL DEFAULT '',
      location_address TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL,
      sampled_at TEXT NOT NULL,
      local_date TEXT NOT NULL,
      slot TEXT NOT NULL,
      weekday INTEGER NOT NULL,
      duration_seconds REAL,
      duration_typical_seconds REAL,
      distance_meters REAL,
      provider TEXT,
      error TEXT,
      UNIQUE(house_slug, location_id, local_date, slot)
    );

    CREATE INDEX IF NOT EXISTS idx_commute_samples_lookup
      ON commute_samples(local_date, slot, house_slug, location_id);
    CREATE INDEX IF NOT EXISTS idx_commute_samples_house
      ON commute_samples(house_slug, sampled_at);
    CREATE INDEX IF NOT EXISTS idx_commute_locations_active
      ON commute_locations(active, label);
  `);

  // Future-proof in-place upgrades.
  const sampleCols = new Set(tableColumns(database, "commute_samples"));
  if (!sampleCols.has("duration_typical_seconds")) {
    database.exec(`ALTER TABLE commute_samples ADD COLUMN duration_typical_seconds REAL`);
  }
}

function openCommuteDb(filePath = getCommuteDbPath()) {
  const resolved = path.resolve(filePath);
  if (db && openedPath === resolved) return db;
  if (db) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    db = null;
    openedPath = null;
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  db = new DatabaseSync(resolved);
  openedPath = resolved;
  ensureSchema(db);
  return db;
}

function getDb() {
  return openCommuteDb();
}

function closeCommuteDb() {
  if (!db) return;
  try {
    db.close();
  } catch {
    /* ignore */
  }
  db = null;
  openedPath = null;
}

function resetCommuteDb(filePath) {
  closeCommuteDb();
  firedSlots.clear();
  missingKeyLogged = false;
  sampleNowLastAt = 0;
  if (filePath) {
    process.env.SURVEY_DB_PATH = filePath;
    delete process.env.HOUSES_DB_PATH;
    try {
      fs.rmSync(filePath, { force: true });
      fs.rmSync(`${filePath}-wal`, { force: true });
      fs.rmSync(`${filePath}-shm`, { force: true });
    } catch {
      /* ignore */
    }
  }
  return openCommuteDb(getCommuteDbPath());
}

/* -------------------- Settings -------------------- */

function defaultSettings() {
  return {
    timezone: DEFAULT_TIMEZONE,
    intervalMinutes: DEFAULT_INTERVAL_MINUTES,
    includeWeekends: false,
    windows: DEFAULT_WINDOWS.map((w) => ({ ...w })),
  };
}

function normalizeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const timezone =
    String(src.timezone || DEFAULT_TIMEZONE)
      .trim()
      .slice(0, 64) || DEFAULT_TIMEZONE;
  return {
    timezone,
    intervalMinutes: normalizeIntervalMinutes(src.intervalMinutes ?? src.interval),
    includeWeekends: Boolean(src.includeWeekends),
    windows: normalizeWindows(src.windows),
  };
}

function loadSettings() {
  const database = getDb();
  const row = database.prepare(`SELECT settings_json FROM commute_settings WHERE id = 1`).get();
  if (!row) return defaultSettings();
  return normalizeSettings(parseJson(row.settings_json, {}));
}

function saveSettings(raw) {
  const settings = normalizeSettings(raw);
  const stamp = nowIso();
  const database = getDb();
  database
    .prepare(
      `INSERT INTO commute_settings (id, settings_json, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         settings_json = excluded.settings_json,
         updated_at = excluded.updated_at`
    )
    .run(JSON.stringify(settings), stamp);
  return { ...settings, updatedAt: stamp };
}

/* -------------------- Locations -------------------- */

function mapLocation(row) {
  if (!row) return null;
  return {
    id: row.id,
    label: row.label || "",
    address: row.address || "",
    lat: row.lat == null ? null : Number(row.lat),
    lng: row.lng == null ? null : Number(row.lng),
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listLocations({ includeInactive = true } = {}) {
  const database = getDb();
  const rows = includeInactive
    ? database
        .prepare(`SELECT * FROM commute_locations ORDER BY active DESC, label COLLATE NOCASE ASC, created_at ASC`)
        .all()
    : database
        .prepare(
          `SELECT * FROM commute_locations WHERE active = 1 ORDER BY label COLLATE NOCASE ASC, created_at ASC`
        )
        .all();
  return rows.map(mapLocation);
}

function getLocation(id) {
  const database = getDb();
  const row = database.prepare(`SELECT * FROM commute_locations WHERE id = ?`).get(String(id || ""));
  return mapLocation(row);
}

async function geocodeLocationAddress(address, provider) {
  const query = String(address || "").trim();
  if (!query) return null;
  if (!provider?.isConfigured?.()) return null;
  try {
    return await provider.geocode(query);
  } catch (err) {
    console.error("[commute] geocode failed:", err.message || err);
    return null;
  }
}

async function createLocation(raw, { provider } = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const label = String(src.label || "").trim().slice(0, 120);
  const address = String(src.address || "").trim().slice(0, 400);
  if (!address) {
    const err = new Error("Address is required.");
    err.statusCode = 400;
    err.code = "MISSING_ADDRESS";
    throw err;
  }
  const id = String(src.id || newId()).trim() || newId();
  const stamp = nowIso();
  const active = src.active === false || src.active === 0 ? 0 : 1;

  let lat = Number.isFinite(Number(src.lat)) ? Number(src.lat) : null;
  let lng = Number.isFinite(Number(src.lng)) ? Number(src.lng) : null;
  const prov = provider || getProvider();
  if (lat == null || lng == null) {
    const coords = await geocodeLocationAddress(address, prov);
    if (coords) {
      lat = coords.lat;
      lng = coords.lng;
    }
  }

  const database = getDb();
  database
    .prepare(
      `INSERT INTO commute_locations (id, label, address, lat, lng, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, label || address, address, lat, lng, active, stamp, stamp);
  return getLocation(id);
}

async function updateLocation(id, raw, { provider } = {}) {
  const existing = getLocation(id);
  if (!existing) {
    const err = new Error("Work location not found.");
    err.statusCode = 404;
    err.code = "NOT_FOUND";
    throw err;
  }
  const src = raw && typeof raw === "object" ? raw : {};
  const label =
    src.label !== undefined ? String(src.label || "").trim().slice(0, 120) : existing.label;
  const address =
    src.address !== undefined
      ? String(src.address || "").trim().slice(0, 400)
      : existing.address;
  if (!address) {
    const err = new Error("Address is required.");
    err.statusCode = 400;
    err.code = "MISSING_ADDRESS";
    throw err;
  }
  const active =
    src.active === undefined ? (existing.active ? 1 : 0) : src.active === false || src.active === 0 ? 0 : 1;

  let lat = existing.lat;
  let lng = existing.lng;
  const addressChanged = address !== existing.address;
  if (src.lat != null && src.lng != null && Number.isFinite(Number(src.lat)) && Number.isFinite(Number(src.lng))) {
    lat = Number(src.lat);
    lng = Number(src.lng);
  } else if (addressChanged) {
    const prov = provider || getProvider();
    const coords = await geocodeLocationAddress(address, prov);
    lat = coords?.lat ?? null;
    lng = coords?.lng ?? null;
  }

  const stamp = nowIso();
  getDb()
    .prepare(
      `UPDATE commute_locations
       SET label = ?, address = ?, lat = ?, lng = ?, active = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(label || address, address, lat, lng, active, stamp, existing.id);
  return getLocation(existing.id);
}

function deleteLocation(id) {
  const existing = getLocation(id);
  if (!existing) {
    const err = new Error("Work location not found.");
    err.statusCode = 404;
    err.code = "NOT_FOUND";
    throw err;
  }
  getDb().prepare(`DELETE FROM commute_locations WHERE id = ?`).run(existing.id);
  return { ok: true, id: existing.id };
}

/* -------------------- Active houses -------------------- */

function isActiveHouseRecord(house, interest) {
  if (!house || house.deletedAt) return false;
  if (isSoldStatus(house.status)) return false;
  const status = interestStatus(interest, house.slug);
  return status === "active";
}

function listActiveHousesForCommute() {
  const { houses } = resolveHouses();
  const interest = loadInterest();
  return houses.filter((house) => isActiveHouseRecord(house, interest));
}

function houseCoords(house, providerPeek) {
  const fromHouse = coordsFromHouse(house, providerPeek);
  if (fromHouse) {
    return {
      lat: fromHouse.lat,
      lng: fromHouse.lng ?? fromHouse.lon,
    };
  }
  const lat = Number(house?.lat);
  const lng = Number(house?.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  return null;
}

/* -------------------- Samples -------------------- */

function mapSample(row) {
  if (!row) return null;
  return {
    id: row.id,
    houseSlug: row.house_slug,
    houseAddress: row.house_address || "",
    locationId: row.location_id,
    locationLabel: row.location_label || "",
    locationAddress: row.location_address || "",
    direction: row.direction,
    sampledAt: row.sampled_at,
    localDate: row.local_date,
    slot: row.slot,
    weekday: row.weekday,
    durationSeconds: row.duration_seconds == null ? null : Number(row.duration_seconds),
    durationTypicalSeconds:
      row.duration_typical_seconds == null ? null : Number(row.duration_typical_seconds),
    distanceMeters: row.distance_meters == null ? null : Number(row.distance_meters),
    provider: row.provider || null,
    error: row.error || null,
  };
}

function insertSample(sample) {
  const database = getDb();
  const id = sample.id || newId();
  try {
    database
      .prepare(
        `INSERT INTO commute_samples (
          id, house_slug, house_address, location_id, location_label, location_address,
          direction, sampled_at, local_date, slot, weekday,
          duration_seconds, duration_typical_seconds, distance_meters, provider, error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        sample.houseSlug,
        sample.houseAddress || "",
        sample.locationId,
        sample.locationLabel || "",
        sample.locationAddress || "",
        sample.direction,
        sample.sampledAt,
        sample.localDate,
        sample.slot,
        sample.weekday,
        sample.durationSeconds ?? null,
        sample.durationTypicalSeconds ?? null,
        sample.distanceMeters ?? null,
        sample.provider || null,
        sample.error || null
      );
    return { inserted: true, sample: mapSample(database.prepare(`SELECT * FROM commute_samples WHERE id = ?`).get(id)) };
  } catch (err) {
    if (String(err.message || "").includes("UNIQUE") || err.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return { inserted: false, duplicate: true };
    }
    throw err;
  }
}

/** Normalize location filter to an array of ids (empty = no filter / all). */
function normalizeLocationIds(filters = {}) {
  const raw =
    filters.locations != null
      ? filters.locations
      : filters.location != null
        ? filters.location
        : [];
  const list = Array.isArray(raw)
    ? raw
    : String(raw || "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
  const seen = new Set();
  const ids = [];
  for (const item of list) {
    const id = String(item || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function listSamples(filters = {}) {
  const where = [];
  const params = [];
  if (filters.house) {
    where.push(`house_slug = ?`);
    params.push(String(filters.house));
  }
  const locationIds = normalizeLocationIds(filters);
  if (locationIds.length === 1) {
    where.push(`location_id = ?`);
    params.push(locationIds[0]);
  } else if (locationIds.length > 1) {
    where.push(`location_id IN (${locationIds.map(() => "?").join(", ")})`);
    params.push(...locationIds);
  }
  if (filters.direction) {
    where.push(`direction = ?`);
    params.push(normalizeDirection(filters.direction));
  }
  if (filters.from) {
    where.push(`local_date >= ?`);
    params.push(String(filters.from).slice(0, 10));
  }
  if (filters.to) {
    where.push(`local_date <= ?`);
    params.push(String(filters.to).slice(0, 10));
  }
  if (filters.slot) {
    where.push(`slot = ?`);
    params.push(String(filters.slot));
  }
  if (filters.okOnly) {
    where.push(`error IS NULL AND duration_seconds IS NOT NULL`);
  }

  const sql = `
    SELECT * FROM commute_samples
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY local_date DESC, slot DESC, house_address COLLATE NOCASE ASC, location_label COLLATE NOCASE ASC
  `;
  const rows = getDb().prepare(sql).all(...params);
  let samples = rows.map(mapSample);

  const offset = Math.max(0, Number(filters.offset) || 0);
  const limit = filters.limit != null ? Math.max(0, Number(filters.limit) || 0) : null;
  const total = samples.length;
  if (offset || limit != null) {
    samples = samples.slice(offset, limit == null ? undefined : offset + limit);
  }
  return { samples, total, offset, limit };
}

function samplesToCsv(samples) {
  const headers = [
    "house_slug",
    "house_address",
    "location_id",
    "location_label",
    "location_address",
    "direction",
    "sampled_at",
    "local_date",
    "slot",
    "weekday",
    "duration_seconds",
    "duration_minutes",
    "duration_typical_seconds",
    "distance_meters",
    "provider",
    "error",
  ];
  const escape = (value) => {
    if (value == null) return "";
    const text = String(value);
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  };
  const lines = [headers.join(",")];
  for (const s of samples) {
    const mins = s.durationSeconds == null ? "" : secondsToMinutes(s.durationSeconds, { decimals: 2 });
    lines.push(
      [
        s.houseSlug,
        s.houseAddress,
        s.locationId,
        s.locationLabel,
        s.locationAddress,
        s.direction,
        s.sampledAt,
        s.localDate,
        s.slot,
        s.weekday,
        s.durationSeconds,
        mins,
        s.durationTypicalSeconds,
        s.distanceMeters,
        s.provider,
        s.error,
      ]
        .map(escape)
        .join(",")
    );
  }
  return `${lines.join("\n")}\n`;
}

function computeStats(filters = {}) {
  const { samples } = listSamples({ ...filters, okOnly: true, limit: null, offset: 0 });
  const locationIdsInSamples = [
    ...new Set(samples.map((s) => s.locationId).filter((id) => id != null && id !== "")),
  ];
  const selectedLocationIds = normalizeLocationIds(filters);
  // Group charts/stats by work location when comparing more than one (All or multi-select).
  const groupByLocation =
    locationIdsInSamples.length > 1 &&
    (selectedLocationIds.length === 0 || selectedLocationIds.length > 1);

  const slotGroupFields = groupByLocation ? ["slot", "direction", "locationId"] : ["slot", "direction"];
  const bySlot = groupStats(samples, slotGroupFields)
    .map((row) => {
      const locationSample =
        groupByLocation && row.locationId
          ? samples.find((s) => s.locationId === row.locationId)
          : null;
      return {
        slot: row.slot,
        direction: row.direction,
        locationId: groupByLocation ? row.locationId || null : null,
        locationLabel: groupByLocation ? locationSample?.locationLabel || row.locationId || "" : null,
        count: row.count,
        median: row.median,
        average: row.average,
        min: row.min,
        max: row.max,
        p90: row.p90,
      };
    })
    .sort((a, b) => {
      const slotDiff = (parseHHMM(a.slot) || 0) - (parseHHMM(b.slot) || 0);
      if (slotDiff !== 0) return slotDiff;
      return String(a.locationLabel || a.locationId || "").localeCompare(
        String(b.locationLabel || b.locationId || ""),
        "en",
        { sensitivity: "base" }
      );
    });

  const morning = samples.filter((s) => s.direction === "to_work");
  const afternoon = samples.filter((s) => s.direction === "to_home");
  const overall = [
    { group: "morning", direction: "to_work", locationId: null, ...summarizeDurations(morning) },
    { group: "afternoon", direction: "to_home", locationId: null, ...summarizeDurations(afternoon) },
    { group: "all", direction: null, locationId: null, ...summarizeDurations(samples) },
  ];

  if (groupByLocation) {
    for (const locationId of locationIdsInSamples) {
      const locSamples = samples.filter((s) => s.locationId === locationId);
      const label = locSamples[0]?.locationLabel || locationId;
      const locMorning = locSamples.filter((s) => s.direction === "to_work");
      const locAfternoon = locSamples.filter((s) => s.direction === "to_home");
      overall.push(
        {
          group: "morning",
          direction: "to_work",
          locationId,
          locationLabel: label,
          ...summarizeDurations(locMorning),
        },
        {
          group: "afternoon",
          direction: "to_home",
          locationId,
          locationLabel: label,
          ...summarizeDurations(locAfternoon),
        }
      );
    }
  }

  const comparison = groupStats(samples, ["houseSlug", "locationId"]).map((row) => {
    const houseSamples = samples.filter(
      (s) => s.houseSlug === row.houseSlug && s.locationId === row.locationId
    );
    const morningStats = summarizeDurations(houseSamples.filter((s) => s.direction === "to_work"));
    const afternoonStats = summarizeDurations(houseSamples.filter((s) => s.direction === "to_home"));
    const first = houseSamples[0] || {};
    return {
      houseSlug: row.houseSlug,
      houseAddress: first.houseAddress || "",
      locationId: row.locationId,
      locationLabel: first.locationLabel || "",
      morningMedian: morningStats.median,
      afternoonMedian: afternoonStats.median,
      morningCount: morningStats.count,
      afternoonCount: afternoonStats.count,
      count: row.count,
      median: row.median,
    };
  });

  comparison.sort((a, b) =>
    String(a.houseAddress || a.houseSlug).localeCompare(String(b.houseAddress || b.houseSlug), "en", {
      sensitivity: "base",
    })
  );

  const distribution = bySlot.map((row) => {
    const slotSamples = samples.filter(
      (s) =>
        s.slot === row.slot &&
        s.direction === row.direction &&
        (!groupByLocation || s.locationId === row.locationId)
    );
    const values = slotSamples
      .map((s) => secondsToMinutes(s.durationSeconds, { decimals: 2 }))
      .filter((n) => n != null);
    return {
      ...row,
      values,
    };
  });

  return {
    bySlot,
    overall,
    comparison,
    distribution,
    sampleCount: samples.length,
    groupByLocation,
    locationIds: locationIdsInSamples,
  };
}

function houseCommuteSummary(houseSlug) {
  const slug = String(houseSlug || "").trim();
  if (!slug) return { locations: [] };
  const { samples } = listSamples({ house: slug, okOnly: true });
  const byLocation = new Map();
  for (const sample of samples) {
    if (!byLocation.has(sample.locationId)) {
      byLocation.set(sample.locationId, {
        locationId: sample.locationId,
        locationLabel: sample.locationLabel,
        locationAddress: sample.locationAddress,
        morning: [],
        afternoon: [],
      });
    }
    const bucket = byLocation.get(sample.locationId);
    if (sample.direction === "to_work") bucket.morning.push(sample);
    else if (sample.direction === "to_home") bucket.afternoon.push(sample);
  }
  const locations = [...byLocation.values()].map((bucket) => ({
    locationId: bucket.locationId,
    locationLabel: bucket.locationLabel,
    locationAddress: bucket.locationAddress,
    morningMedianMinutes: summarizeDurations(bucket.morning).median,
    afternoonMedianMinutes: summarizeDurations(bucket.afternoon).median,
    morningCount: bucket.morning.length,
    afternoonCount: bucket.afternoon.length,
  }));
  locations.sort((a, b) =>
    String(a.locationLabel).localeCompare(String(b.locationLabel), "en", { sensitivity: "base" })
  );
  return { houseSlug: slug, locations };
}

function exportCommuteSection() {
  return {
    settings: loadSettings(),
    locations: listLocations({ includeInactive: true }),
    samples: listSamples({}).samples,
  };
}

/* -------------------- Sampling run -------------------- */

async function resolveHousePoint(house, provider) {
  let coords = houseCoords(house);
  if (coords) return coords;
  if (!provider?.isConfigured?.()) return null;
  try {
    const geo = await provider.geocode(house.address);
    if (geo) return geo;
  } catch (err) {
    console.error("[commute] house geocode failed:", err.message || err);
  }
  return null;
}

/**
 * Run one sampling pass for the given slot context.
 * Does not backfill; callers only invoke for "now" slots (or sample-now).
 */
async function runSamplePass({
  slot,
  localDate,
  weekday,
  direction,
  provider,
  sampledAt = nowIso(),
  log = console,
} = {}) {
  const prov = provider || getProvider();
  if (!prov.isConfigured()) {
    if (!missingKeyLogged) {
      const msg = `[commute] scheduler idle — ${missingKeyMessage()}`;
      if (typeof log.warn === "function") log.warn(msg);
      else log.log(msg);
      missingKeyLogged = true;
    }
    return { ok: false, reason: "api_key_missing", inserted: 0, skipped: 0 };
  }

  const settings = loadSettings();
  const locations = listLocations({ includeInactive: false }).filter(
    (loc) => loc.lat != null && loc.lng != null
  );
  const houses = listActiveHousesForCommute();

  if (!locations.length) {
    return { ok: true, reason: "no_locations", inserted: 0, skipped: 0 };
  }
  if (!houses.length) {
    return { ok: true, reason: "no_houses", inserted: 0, skipped: 0 };
  }

  const dir = normalizeDirection(direction || "to_work");
  const pairs = [];
  const meta = [];

  for (const house of houses) {
    const originHome = await resolveHousePoint(house, prov);
    if (!originHome) {
      for (const loc of locations) {
        insertSample({
          houseSlug: house.slug,
          houseAddress: house.address || house.slug,
          locationId: loc.id,
          locationLabel: loc.label,
          locationAddress: loc.address,
          direction: dir,
          sampledAt,
          localDate,
          slot,
          weekday,
          provider: prov.name,
          error: "house_geocode_failed",
        });
      }
      continue;
    }
    for (const loc of locations) {
      const work = { lat: loc.lat, lng: loc.lng };
      const origin = dir === "to_work" ? originHome : work;
      const destination = dir === "to_work" ? work : originHome;
      const id = `${house.slug}|${loc.id}`;
      pairs.push({ id, origin, destination });
      meta.push({ id, house, loc });
    }
  }

  let results = [];
  try {
    results = await prov.routeMatrix(pairs, { departAt: "now" });
  } catch (err) {
    log.error?.("[commute] route matrix failed:", err.message || err);
    results = pairs.map((pair) => ({
      id: pair.id,
      provider: prov.name,
      error: err.message || "route_failed",
    }));
  }

  const byId = new Map(results.map((r) => [r.id, r]));
  let inserted = 0;
  let skipped = 0;
  let errors = 0;

  for (const item of meta) {
    const result = byId.get(item.id) || { error: "missing_result", provider: prov.name };
    const write = insertSample({
      houseSlug: item.house.slug,
      houseAddress: item.house.address || item.house.slug,
      locationId: item.loc.id,
      locationLabel: item.loc.label,
      locationAddress: item.loc.address,
      direction: dir,
      sampledAt,
      localDate,
      slot,
      weekday,
      durationSeconds: result.durationSeconds ?? null,
      durationTypicalSeconds: result.durationTypicalSeconds ?? null,
      distanceMeters: result.distanceMeters ?? null,
      provider: result.provider || prov.name,
      error: result.error || null,
    });
    if (write.duplicate) skipped += 1;
    else if (write.inserted) {
      inserted += 1;
      if (result.error) errors += 1;
    }
  }

  return {
    ok: true,
    inserted,
    skipped,
    errors,
    pairs: pairs.length,
    slot,
    localDate,
    direction: dir,
    provider: prov.name,
    timezone: settings.timezone,
  };
}

async function sampleNow(options = {}) {
  const now = options.now || new Date();
  const force = Boolean(options.force);
  const since = Date.now() - sampleNowLastAt;
  if (!force && sampleNowLastAt && since < SAMPLE_NOW_COOLDOWN_MS) {
    const err = new Error(
      `Sample-now is rate-limited. Try again in ${Math.ceil((SAMPLE_NOW_COOLDOWN_MS - since) / 1000)}s.`
    );
    err.statusCode = 429;
    err.code = "RATE_LIMITED";
    throw err;
  }

  const settings = loadSettings();
  const parts = getZonedParts(now, settings.timezone);
  // Prefer the configured slot if we're on one; otherwise use nearest window direction by time of day.
  const live = currentSlot(settings, now);
  let slot = live?.slot || parts.hhmm;
  let direction = live?.direction;
  if (!direction) {
    const morningEnd = parseHHMM("12:00");
    const mins = parts.hour * 60 + parts.minute;
    direction = mins < morningEnd ? "to_work" : "to_home";
  }

  const result = await runSamplePass({
    slot,
    localDate: parts.localDate,
    weekday: parts.weekday,
    direction,
    provider: options.provider,
    sampledAt: nowIso(),
    log: options.log || console,
  });
  sampleNowLastAt = Date.now();
  return result;
}

function providerStatus(env = process.env) {
  const name = providerName(env);
  const configured = isConfigured(env);
  return {
    provider: name,
    configured,
    message: configured ? null : missingKeyMessage(env),
  };
}

/* -------------------- Scheduler -------------------- */

function maybeRunSchedulerTick({ now = new Date(), log = console, provider } = {}) {
  const settings = loadSettings();
  const live = currentSlot(settings, now);
  if (!live) return { ran: false, reason: "not_a_slot" };

  const key = `${live.localDate}|${live.slot}`;
  if (firedSlots.has(key)) return { ran: false, reason: "already_fired" };
  firedSlots.add(key);

  // Bound memory: keep ~2 days of keys.
  if (firedSlots.size > 200) {
    const keepPrefix = live.localDate;
    for (const item of [...firedSlots]) {
      if (!item.startsWith(keepPrefix) && !item.startsWith(live.localDate.slice(0, 8))) {
        firedSlots.delete(item);
      }
    }
  }

  if (!isConfigured()) {
    if (!missingKeyLogged) {
      const msg = `[commute] scheduler idle — ${missingKeyMessage()}`;
      if (typeof log.warn === "function") log.warn(msg);
      else log.log(msg);
      missingKeyLogged = true;
    }
    return { ran: false, reason: "api_key_missing" };
  }

  // Fire and forget; errors logged inside.
  Promise.resolve()
    .then(() =>
      runSamplePass({
        slot: live.slot,
        localDate: live.localDate,
        weekday: live.weekday,
        direction: live.direction,
        provider,
        log,
      })
    )
    .then((result) => {
      log.log(
        `[commute] sampled ${result.inserted} rows for ${result.localDate} ${result.slot} (${result.direction}); skipped ${result.skipped}`
      );
    })
    .catch((err) => {
      log.error("[commute] sample pass failed:", err.message || err);
    });

  return { ran: true, slot: live.slot, localDate: live.localDate, direction: live.direction };
}

function startCommuteScheduler({
  intervalMs = 15_000,
  enabled = true,
  log = console,
  provider,
} = {}) {
  if (!enabled) {
    log.log("[commute] scheduler disabled");
    return { stop() {} };
  }
  log.log(`[commute] scheduler every ${Math.round(intervalMs / 1000)}s (${providerName()})`);
  maybeRunSchedulerTick({ log, provider });
  const timer = setInterval(() => maybeRunSchedulerTick({ log, provider }), intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = {
  DEFAULT_DB_PATH,
  DIRECTIONS,
  SAMPLE_NOW_COOLDOWN_MS,
  getCommuteDbPath,
  openCommuteDb,
  closeCommuteDb,
  resetCommuteDb,
  ensureSchema,
  defaultSettings,
  normalizeSettings,
  loadSettings,
  saveSettings,
  listLocations,
  getLocation,
  createLocation,
  updateLocation,
  deleteLocation,
  isActiveHouseRecord,
  listActiveHousesForCommute,
  insertSample,
  listSamples,
  normalizeLocationIds,
  samplesToCsv,
  computeStats,
  houseCommuteSummary,
  exportCommuteSection,
  runSamplePass,
  sampleNow,
  providerStatus,
  maybeRunSchedulerTick,
  startCommuteScheduler,
};
