const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const dbPath = path.join(os.tmpdir(), `commute-test-${process.pid}.db`);
process.env.GIT_PULL_ENABLED = "false";
process.env.USE_SAMPLE_DATA = "true";
process.env.GEOCODE_PREFETCH = "false";
process.env.SURVEY_DB_PATH = dbPath;
process.env.GEOCODE_CACHE_PATH = path.join(os.tmpdir(), `geocode-commute-${process.pid}.json`);
process.env.RANKINGS_PATH = path.join(os.tmpdir(), `rankings-commute-${process.pid}.json`);
process.env.INTEREST_PATH = path.join(os.tmpdir(), `interest-commute-${process.pid}.json`);
process.env.GEOFENCES_PATH = path.join(os.tmpdir(), `geofences-commute-${process.pid}.json`);
delete process.env.TOMTOM_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.HOUSE_DATA_API_TOKEN;

const {
  resetCommuteDb,
  closeCommuteDb,
  insertSample,
  listSamples,
  createLocation,
  loadSettings,
  saveSettings,
  computeStats,
  sampleNow,
  providerStatus,
} = require("../lib/commute");
const { exportAllData, resetHousesDb, closeHousesDb } = require("../lib/houses-db");
const { app } = require("../server");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

describe("commute db + dedupe", () => {
  before(() => {
    resetCommuteDb(dbPath);
    try {
      resetHousesDb(dbPath);
    } catch {
      /* schema created via commute */
    }
  });

  after(() => {
    closeCommuteDb();
    closeHousesDb();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("defaults settings and persists edits", () => {
    const defaults = loadSettings();
    assert.equal(defaults.timezone, "America/Chicago");
    assert.equal(defaults.intervalMinutes, 30);
    assert.equal(defaults.includeWeekends, false);
    assert.equal(defaults.windows[0].direction, "to_work");
    assert.equal(defaults.windows[1].direction, "to_home");

    const saved = saveSettings({
      ...defaults,
      includeWeekends: true,
      windows: [
        { ...defaults.windows[0], direction: "to_home" },
        { ...defaults.windows[1], direction: "to_work" },
      ],
    });
    assert.equal(saved.includeWeekends, true);
    assert.equal(loadSettings().windows[0].direction, "to_home");
  });

  it("dedupes samples on house + location + local_date + slot", () => {
    const base = {
      houseSlug: "demo-house",
      houseAddress: "1 Demo St",
      locationId: "work-1",
      locationLabel: "Office",
      locationAddress: "2 Work Ave",
      direction: "to_work",
      sampledAt: "2026-01-15T13:00:00.000Z",
      localDate: "2026-01-15",
      slot: "07:00",
      weekday: 4,
      durationSeconds: 600,
      provider: "test",
    };
    const first = insertSample(base);
    assert.equal(first.inserted, true);
    const second = insertSample({ ...base, durationSeconds: 999 });
    assert.equal(second.duplicate, true);
    const { samples } = listSamples({ house: "demo-house", slot: "07:00" });
    assert.equal(samples.length, 1);
    assert.equal(samples[0].durationSeconds, 600);
  });

  it("computes stats from stored samples", () => {
    insertSample({
      houseSlug: "demo-house",
      houseAddress: "1 Demo St",
      locationId: "work-1",
      locationLabel: "Office",
      locationAddress: "2 Work Ave",
      direction: "to_home",
      sampledAt: "2026-01-15T22:00:00.000Z",
      localDate: "2026-01-15",
      slot: "16:00",
      weekday: 4,
      durationSeconds: 900,
      provider: "test",
    });
    const stats = computeStats({ house: "demo-house" });
    assert.ok(stats.bySlot.length >= 1);
    assert.ok(stats.comparison.some((row) => row.houseSlug === "demo-house"));
    const afternoon = stats.overall.find((row) => row.group === "afternoon" && !row.locationId);
    assert.equal(afternoon.count, 1);
    assert.equal(afternoon.median, 15);
  });

  it("filters by multiple work locations and groups chart stats when comparing", () => {
    const base = {
      houseSlug: "multi-house",
      houseAddress: "9 Multi St",
      direction: "to_work",
      sampledAt: "2026-02-02T13:00:00.000Z",
      localDate: "2026-02-02",
      slot: "07:00",
      weekday: 1,
      provider: "test",
    };
    insertSample({
      ...base,
      locationId: "work-a",
      locationLabel: "HQ",
      locationAddress: "1 HQ",
      durationSeconds: 600,
    });
    insertSample({
      ...base,
      locationId: "work-b",
      locationLabel: "Lab",
      locationAddress: "2 Lab",
      durationSeconds: 1200,
      sampledAt: "2026-02-02T13:05:00.000Z",
    });
    insertSample({
      ...base,
      locationId: "work-c",
      locationLabel: "Depot",
      locationAddress: "3 Depot",
      durationSeconds: 1800,
      sampledAt: "2026-02-02T13:10:00.000Z",
    });

    const onlyA = listSamples({ house: "multi-house", locations: ["work-a"] });
    assert.equal(onlyA.samples.length, 1);
    assert.equal(onlyA.samples[0].locationId, "work-a");

    const aAndB = listSamples({ house: "multi-house", location: "work-a,work-b" });
    assert.equal(aAndB.samples.length, 2);

    const singleStats = computeStats({ house: "multi-house", locations: ["work-a"] });
    assert.equal(singleStats.groupByLocation, false);
    assert.equal(singleStats.bySlot.length, 1);
    assert.equal(singleStats.bySlot[0].median, 10);

    const multiStats = computeStats({ house: "multi-house", locations: ["work-a", "work-b"] });
    assert.equal(multiStats.groupByLocation, true);
    assert.equal(multiStats.bySlot.length, 2);
    assert.ok(multiStats.bySlot.every((row) => row.locationId));
    assert.ok(multiStats.distribution.some((row) => row.locationLabel === "HQ"));
    assert.ok(multiStats.distribution.some((row) => row.locationLabel === "Lab"));

    const allStats = computeStats({ house: "multi-house" });
    assert.equal(allStats.groupByLocation, true);
    assert.equal(allStats.bySlot.length, 3);
  });

  it("exports a commute section without breaking the houses export shape", () => {
    const data = exportAllData();
    assert.ok(Array.isArray(data.houses));
    assert.ok(data.interest);
    assert.ok(Array.isArray(data.rankings));
    assert.ok(data.commute);
    assert.ok(Array.isArray(data.commute.locations));
    assert.ok(Array.isArray(data.commute.samples));
    assert.equal(data.commute.settings.timezone, "America/Chicago");
  });

  it("sampleNow is a no-op with a clear reason when no API key is set", async () => {
    const status = providerStatus();
    assert.equal(status.configured, false);
    const result = await sampleNow({ force: true });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "api_key_missing");
  });
});

describe("commute API", () => {
  let server;
  let port;

  before(async () => {
    resetCommuteDb(path.join(os.tmpdir(), `commute-api-${process.pid}.db`));
    server = http.createServer(app);
    port = await listen(server);
  });

  after(() => {
    server.close();
    closeCommuteDb();
  });

  it("wraps window time inputs and styles them for iOS Safari width", () => {
    const css = fs.readFileSync(path.join(__dirname, "../public/css/styles.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "../public/js/commute.js"), "utf8");
    assert.match(js, /commute-time-wrap/);
    assert.match(js, /type="time"/);
    assert.match(css, /\.commute-time-wrap/);
    assert.match(css, /input\[type="time"\].*-webkit-appearance:\s*none/s);
    assert.match(css, /::-webkit-datetime-edit/);
  });

  it("serves the Commute page and settings/locations endpoints", async () => {
    const page = await fetch(`http://127.0.0.1:${port}/commute`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /Work locations/);
    assert.match(html, /href="\/commute"/);
    assert.match(html, /filter-location/);
    assert.match(html, /commute-location-chips/);

    const settings = await fetch(`http://127.0.0.1:${port}/api/commute/settings`);
    const settingsData = await settings.json();
    assert.equal(settings.status, 200);
    assert.equal(settingsData.settings.timezone, "America/Chicago");
    assert.equal(settingsData.provider.configured, false);

    const created = await fetch(`http://127.0.0.1:${port}/api/commute/locations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: "HQ",
        address: "123 Test Ave, Dallas, TX",
        lat: 32.8,
        lng: -96.8,
      }),
    });
    const createdData = await created.json();
    assert.equal(created.status, 201);
    assert.equal(createdData.location.label, "HQ");

    const list = await fetch(`http://127.0.0.1:${port}/api/commute/locations`);
    const listData = await list.json();
    assert.ok(listData.locations.some((l) => l.label === "HQ"));

    const csv = await fetch(`http://127.0.0.1:${port}/api/commute/samples?format=csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type") || "", /csv/);
    const csvText = await csv.text();
    assert.match(csvText, /house_slug/);
  });

  it("rate-limits sample-now", async () => {
    const first = await fetch(`http://127.0.0.1:${port}/api/commute/sample-now`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(first.status, 200);
    const second = await fetch(`http://127.0.0.1:${port}/api/commute/sample-now`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(second.status, 429);
  });

  it("accepts multi-location filters on stats and samples", async () => {
    const { insertSample, resetCommuteDb } = require("../lib/commute");
    resetCommuteDb(path.join(os.tmpdir(), `commute-api-multi-${process.pid}.db`));
    insertSample({
      houseSlug: "api-house",
      houseAddress: "1 Api St",
      locationId: "loc-1",
      locationLabel: "One",
      locationAddress: "A",
      direction: "to_work",
      sampledAt: "2026-03-01T13:00:00.000Z",
      localDate: "2026-03-01",
      slot: "07:00",
      weekday: 1,
      durationSeconds: 600,
      provider: "test",
    });
    insertSample({
      houseSlug: "api-house",
      houseAddress: "1 Api St",
      locationId: "loc-2",
      locationLabel: "Two",
      locationAddress: "B",
      direction: "to_work",
      sampledAt: "2026-03-01T13:05:00.000Z",
      localDate: "2026-03-01",
      slot: "07:00",
      weekday: 1,
      durationSeconds: 900,
      provider: "test",
    });

    const statsRes = await fetch(
      `http://127.0.0.1:${port}/api/commute/stats?house=api-house&location=loc-1,loc-2`
    );
    const stats = await statsRes.json();
    assert.equal(statsRes.status, 200);
    assert.equal(stats.groupByLocation, true);
    assert.equal(stats.sampleCount, 2);
    assert.ok(stats.bySlot.some((row) => row.locationId === "loc-1"));
    assert.ok(stats.bySlot.some((row) => row.locationId === "loc-2"));

    const samplesRes = await fetch(
      `http://127.0.0.1:${port}/api/commute/samples?house=api-house&location=loc-1&limit=10`
    );
    const samples = await samplesRes.json();
    assert.equal(samplesRes.status, 200);
    assert.equal(samples.total, 1);
    assert.equal(samples.samples[0].locationId, "loc-1");
  });
});
