require("dotenv").config();

const path = require("path");
const express = require("express");
const { resolveHouses, getBudget, getHousesDir, SAMPLE_DIR, coordsFromHouse, schoolIdsOf } = require("./lib/houses");
const { buildGraveyard, buildNotInterested } = require("./lib/graveyard");
const { applyRankings, loadRankings, saveRankings } = require("./lib/rankings");
const { startGitPullLoop } = require("./lib/git-pull");
const { postToHouseTracker, postHouseTrackerPayload } = require("./lib/webhook");
const { getGeocoder, isPrefetchEnabled } = require("./lib/geocode");
const {
  loadInterest,
  saveInterest,
  markNotInterested,
  requestReactivation,
  interestStatus,
  reactivationInput,
} = require("./lib/interest");
const {
  loadGeofences,
  saveGeofences,
  geofencesContaining,
  housePoint,
} = require("./lib/geofences");
const { resolveSchools } = require("./lib/schools");
const {
  listQuestions,
  createQuestion,
  updateQuestion,
  archiveQuestion,
  reorderQuestions,
  listAnswersForHouse,
  saveAnswersForHouse,
  surveyStatusForHouse,
  houseAnswerSummaries,
  listSections,
  createSection,
  updateSection,
  deleteSection,
  reorderSections,
  importSurvey,
  groupQuestionsBySection,
  maybeSeedSurveyFromFile,
  QUESTION_TYPES,
} = require("./lib/survey");
const {
  loadPrerequisites,
  savePrerequisites,
  scoreHouse,
} = require("./lib/prerequisites");
const {
  maybeImportHousesFromDisk,
  upsertHouse,
  appendPricePoint,
  patchHouseStatus,
  softDeleteHouse,
  getHouseRow,
  exportAllData,
  exportCsv,
  getHousesDbPath,
  maybeMergeHouseSchoolAssignments,
} = require("./lib/houses-db");
const fs = require("fs");
const { mountAuth, logAuthStartup } = require("./lib/auth");
const { replaceSiteHeader } = require("./lib/site-header");
const {
  loadSettings: loadCommuteSettings,
  saveSettings: saveCommuteSettings,
  listLocations: listCommuteLocations,
  getLocation: getCommuteLocation,
  createLocation: createCommuteLocation,
  updateLocation: updateCommuteLocation,
  deleteLocation: deleteCommuteLocation,
  listSamples: listCommuteSamples,
  normalizeLocationIds,
  samplesToCsv,
  computeStats: computeCommuteStats,
  houseCommuteSummary,
  sampleNow: commuteSampleNow,
  providerStatus: commuteProviderStatus,
  startCommuteScheduler,
  openCommuteDb,
} = require("./lib/commute");

function sendPublicHtml(res, relativeFile, pathname) {
  const filePath = path.join(__dirname, "public", relativeFile);
  const html = fs.readFileSync(filePath, "utf8");
  res.type("html").send(replaceSiteHeader(html, pathname));
}

function commuteQueryFilters(query = {}) {
  const locationRaw = query.location ?? query.locations ?? "";
  const locationParts = Array.isArray(locationRaw)
    ? locationRaw.flatMap((part) => String(part).split(","))
    : String(locationRaw).split(",");
  const locations = normalizeLocationIds({ locations: locationParts });
  return {
    house: typeof query.house === "string" ? query.house.trim() : "",
    locations,
    location: locations.length === 1 ? locations[0] : locations.length ? locations.join(",") : "",
    direction: typeof query.direction === "string" ? query.direction.trim() : "",
    from: typeof query.from === "string" ? query.from.trim() : "",
    to: typeof query.to === "string" ? query.to.trim() : "",
    slot: typeof query.slot === "string" ? query.slot.trim() : "",
  };
}

const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: false, limit: "32kb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

mountAuth(app);

// Pretty page routes (before static) so the shared header is injected consistently.
app.get("/", (_req, res) => {
  sendPublicHtml(res, "index.html", "/");
});

app.get("/about", (_req, res) => {
  sendPublicHtml(res, "about.html", "/about");
});

app.get("/rankings", (_req, res) => {
  sendPublicHtml(res, "rankings.html", "/rankings");
});

app.get("/map", (_req, res) => {
  sendPublicHtml(res, "map.html", "/map");
});

app.get("/setup", (_req, res) => {
  sendPublicHtml(res, "setup.html", "/setup");
});

app.get("/manage", (_req, res) => {
  sendPublicHtml(res, "manage.html", "/manage");
});

app.get("/commute", (_req, res) => {
  sendPublicHtml(res, "commute.html", "/commute");
});

app.get("/loan-calculator", (_req, res) => {
  sendPublicHtml(res, "loan-calculator.html", "/loan-calculator");
});

app.use(express.static(path.join(__dirname, "public")));

// Legacy pages → Setup / Manage / House Details.
app.get("/add", (_req, res) => {
  res.redirect(302, "/manage?tab=add");
});

app.get("/graveyard", (_req, res) => {
  res.redirect(302, "/manage?tab=graveyard");
});

app.get("/prerequisites", (_req, res) => {
  res.redirect(302, "/setup?tab=prerequisites");
});

app.get("/survey", (req, res) => {
  const mode = typeof req.query.mode === "string" ? req.query.mode.trim().toLowerCase() : "";
  const house = typeof req.query.house === "string" ? req.query.house.trim() : "";
  if (mode === "edit" || mode === "setup") {
    res.redirect(302, "/setup?tab=survey");
    return;
  }
  if (house) {
    res.redirect(302, `/?house=${encodeURIComponent(house)}#survey-section`);
    return;
  }
  res.redirect(302, "/setup?tab=survey");
});

app.get("/survey/fill", (req, res) => {
  const house = typeof req.query.house === "string" ? req.query.house.trim() : "";
  if (house) {
    res.redirect(302, `/?house=${encodeURIComponent(house)}#survey-section`);
    return;
  }
  res.redirect(302, "/#survey-section");
});

function currentHouses() {
  return resolveHouses({
    housesDir: getHousesDir(),
    sampleDir: SAMPLE_DIR,
    useSampleData: process.env.USE_SAMPLE_DATA,
  });
}

function decorateHouse(house, { interest, geofences }) {
  const peeked = getGeocoder().peek(house.address);
  const coords = coordsFromHouse(house, peeked);
  const decorated = {
    ...house,
    schoolIds: schoolIdsOf(house),
    coords,
    interestStatus: interestStatus(interest, house.slug),
  };
  const point = housePoint(decorated);
  decorated.inside = point ? geofencesContaining(point.lat, point.lng, geofences).map((fence) => fence.name) : [];
  return decorated;
}

function snapshot() {
  const result = currentHouses();
  const interest = loadInterest();
  const { geofences } = loadGeofences();
  const schools = resolveSchools({ source: result.source });
  return {
    ...result,
    interest: {
      notInterested: interest.notInterested,
      pendingReactivation: interest.pendingReactivation,
    },
    geofences,
    schools: schools.schools,
    schoolSource: schools.source,
  };
}

app.get("/api/houses", (_req, res) => {
  try {
    const data = snapshot();
    const houses = data.houses.map((house) =>
      decorateHouse(house, { interest: data.interest, geofences: data.geofences })
    );
    res.json({
      budget: getBudget(),
      source: data.source,
      houses,
      interest: data.interest,
      geofences: data.geofences,
      schools: data.schools,
    });
    if (isPrefetchEnabled()) {
      getGeocoder().prefetch(data.houses.map((house) => house.address));
    }
  } catch (err) {
    console.error("[api] failed to load houses:", err);
    res.status(500).json({ error: "Failed to load houses." });
  }
});

app.get("/api/geocode", async (req, res) => {
  const address = String(req.query.address || "").trim();
  if (!address) {
    return res.status(400).json({ error: "Missing address." });
  }
  try {
    const coords = await getGeocoder().geocode(address);
    if (!coords) {
      return res.status(404).json({ error: "Could not locate that address.", coords: null });
    }
    return res.json({ address, coords });
  } catch (err) {
    console.error("[api] geocode failed:", err);
    return res.status(502).json({ error: "Geocoding failed.", coords: null });
  }
});

app.get("/api/graveyard", (_req, res) => {
  try {
    const data = snapshot();
    const sold = buildGraveyard(data.houses);
    const notInterested = buildNotInterested(data.houses, data.interest);
    res.json({
      source: data.source,
      houses: sold,
      sold,
      notInterested,
    });
  } catch (err) {
    console.error("[api] failed to load graveyard:", err);
    res.status(500).json({ error: "Failed to load graveyard." });
  }
});

app.get("/api/rankings", (_req, res) => {
  try {
    const result = currentHouses();
    const loaded = loadRankings();
    const ordered = applyRankings(result.houses, loaded.slugs);
    res.json({
      slugs: ordered.map((house) => house.slug),
      source: loaded.source,
    });
  } catch (err) {
    console.error("[api] failed to load rankings:", err);
    res.status(500).json({ error: "Failed to load rankings." });
  }
});

app.post("/api/rankings", (req, res) => {
  if (!Array.isArray(req.body?.slugs)) {
    return res.status(400).json({ error: 'Send { "slugs": ["address-slug", ...] }.' });
  }
  try {
    const result = currentHouses();
    const ordered = applyRankings(result.houses, req.body.slugs);
    const slugs = saveRankings(ordered.map((house) => house.slug));
    return res.json({ ok: true, slugs });
  } catch (err) {
    console.error("[api] failed to save rankings:", err);
    return res.status(500).json({ error: "Failed to save rankings." });
  }
});

app.get("/api/interest", (_req, res) => {
  try {
    const interest = loadInterest();
    res.json({
      notInterested: interest.notInterested,
      pendingReactivation: interest.pendingReactivation,
      source: interest.source,
    });
  } catch (err) {
    console.error("[api] failed to load interest:", err);
    res.status(500).json({ error: "Failed to load interest." });
  }
});

function findHouse(slug) {
  const result = currentHouses();
  const house = result.houses.find((item) => item.slug === slug) || null;
  return { result, house };
}

app.post("/api/interest/not-interested", (req, res) => {
  const slug = String(req.body?.slug || "").trim();
  if (!slug) {
    return res.status(400).json({ error: "Missing slug." });
  }
  try {
    const { house } = findHouse(slug);
    if (!house) {
      return res.status(404).json({ error: "Unknown house." });
    }
    const saved = saveInterest(markNotInterested(loadInterest(), slug));
    return res.json({ ok: true, interest: saved, status: "notInterested" });
  } catch (err) {
    console.error("[api] failed to mark not interested:", err);
    return res.status(500).json({ error: "Failed to update interest." });
  }
});

app.post("/api/interest/reactivate", async (req, res) => {
  const slug = String(req.body?.slug || "").trim();
  if (!slug) {
    return res.status(400).json({ error: "Missing slug." });
  }
  try {
    const { house } = findHouse(slug);
    if (!house) {
      return res.status(404).json({ error: "Unknown house." });
    }
    const current = loadInterest();
    if (interestStatus(current, slug) === "active") {
      return res.status(409).json({ error: "House is already on the interested list." });
    }
    const saved = saveInterest(requestReactivation(current, slug));
    const payload = {
      action: "reactivate",
      slug,
      input: reactivationInput(house),
    };
    try {
      await postHouseTrackerPayload(payload);
      return res.json({
        ok: true,
        interest: saved,
        status: "pendingReactivation",
        webhook: payload,
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        error: err.message || "Could not send the request.",
        code: err.code,
        interest: saved,
        status: "pendingReactivation",
        webhook: payload,
      });
    }
  } catch (err) {
    console.error("[api] failed to request reactivation:", err);
    return res.status(500).json({ error: "Failed to request reactivation." });
  }
});

app.get("/api/geofences", (_req, res) => {
  try {
    const loaded = loadGeofences();
    res.json({ geofences: loaded.geofences, source: loaded.source });
  } catch (err) {
    console.error("[api] failed to load geofences:", err);
    res.status(500).json({ error: "Failed to load geofences." });
  }
});

app.post("/api/geofences", (req, res) => {
  const incoming = Array.isArray(req.body) ? req.body : req.body?.geofences;
  if (!Array.isArray(incoming)) {
    return res.status(400).json({ error: 'Send an array of geofences, or { "geofences": [...] }.' });
  }
  try {
    const geofences = saveGeofences(incoming);
    return res.json({ ok: true, geofences });
  } catch (err) {
    console.error("[api] failed to save geofences:", err);
    return res.status(500).json({ error: "Failed to save geofences." });
  }
});

app.get("/api/schools", (_req, res) => {
  try {
    const result = currentHouses();
    const loaded = resolveSchools({ source: result.source });
    res.json({ schools: loaded.schools, source: loaded.source });
  } catch (err) {
    console.error("[api] failed to load schools:", err);
    res.status(500).json({ error: "Failed to load schools." });
  }
});

app.post("/api/houses", async (req, res) => {
  const input = String(req.body?.input || "").trim();
  if (!input) {
    return res.status(400).json({ error: "Enter a Zillow link or a street address." });
  }

  try {
    await postToHouseTracker(input);
    return res.json({
      ok: true,
      message:
        "Request sent. House Tracker will look this up on Zillow through a browser, so it can take a few minutes. The house should appear on House Details after that — usually within a couple of minutes of the bot finishing.",
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: err.message || "Could not send the request.",
      code: err.code,
    });
  }
});

function surveyError(res, err, fallback) {
  const status = err.statusCode || 500;
  if (status >= 500) console.error("[api] survey error:", err);
  return res.status(status).json({
    error: err.message || fallback,
    code: err.code,
  });
}

app.get("/api/survey/questions", (req, res) => {
  try {
    const includeArchived =
      req.query.includeArchived === "1" ||
      req.query.includeArchived === "true" ||
      req.query.archived === "1";
    const questions = listQuestions({ includeArchived });
    const sections = listSections();
    res.json({
      questions,
      sections,
      groups: groupQuestionsBySection(questions, sections),
      types: QUESTION_TYPES,
    });
  } catch (err) {
    surveyError(res, err, "Failed to load survey questions.");
  }
});

app.post("/api/survey/questions", (req, res) => {
  try {
    const question = createQuestion(req.body || {});
    return res.status(201).json({ ok: true, question });
  } catch (err) {
    return surveyError(res, err, "Failed to create question.");
  }
});

app.put("/api/survey/questions/reorder", (req, res) => {
  try {
    const ids = Array.isArray(req.body) ? req.body : req.body?.ids;
    const sectionId = Array.isArray(req.body) ? undefined : req.body?.sectionId;
    const questions = reorderQuestions(ids, sectionId);
    return res.json({
      ok: true,
      questions,
      sections: listSections(),
      groups: groupQuestionsBySection(questions, listSections()),
    });
  } catch (err) {
    return surveyError(res, err, "Failed to reorder questions.");
  }
});

app.put("/api/survey/questions/:id", (req, res) => {
  try {
    const question = updateQuestion(req.params.id, req.body || {});
    return res.json({ ok: true, question });
  } catch (err) {
    return surveyError(res, err, "Failed to update question.");
  }
});

app.delete("/api/survey/questions/:id", (req, res) => {
  try {
    const question = archiveQuestion(req.params.id);
    return res.json({ ok: true, question });
  } catch (err) {
    return surveyError(res, err, "Failed to delete question.");
  }
});

app.get("/api/survey/sections", (_req, res) => {
  try {
    return res.json({ sections: listSections() });
  } catch (err) {
    return surveyError(res, err, "Failed to load survey sections.");
  }
});

app.post("/api/survey/sections", (req, res) => {
  try {
    const section = createSection(req.body || {});
    return res.status(201).json({ ok: true, section });
  } catch (err) {
    return surveyError(res, err, "Failed to create section.");
  }
});

app.put("/api/survey/sections/reorder", (req, res) => {
  try {
    const ids = Array.isArray(req.body) ? req.body : req.body?.ids;
    const sections = reorderSections(ids);
    return res.json({ ok: true, sections });
  } catch (err) {
    return surveyError(res, err, "Failed to reorder sections.");
  }
});

app.put("/api/survey/sections/:id", (req, res) => {
  try {
    const section = updateSection(req.params.id, req.body || {});
    return res.json({ ok: true, section });
  } catch (err) {
    return surveyError(res, err, "Failed to update section.");
  }
});

app.delete("/api/survey/sections/:id", (req, res) => {
  try {
    const section = deleteSection(req.params.id);
    return res.json({ ok: true, section });
  } catch (err) {
    return surveyError(res, err, "Failed to delete section.");
  }
});

app.post("/api/survey/import", (req, res) => {
  try {
    const result = importSurvey(req.body || {});
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    return surveyError(res, err, "Failed to import survey.");
  }
});

app.get("/api/survey/answers/:slug", (req, res) => {
  try {
    const slug = String(req.params.slug || "").trim();
    if (!slug) {
      return res.status(400).json({ error: "Missing house slug." });
    }
    const questions = listQuestions({ includeArchived: false });
    const sections = listSections();
    const answers = listAnswersForHouse(slug);
    const status = surveyStatusForHouse(slug, questions);
    return res.json({
      slug,
      questions,
      sections,
      groups: groupQuestionsBySection(questions, sections),
      answers,
      status,
    });
  } catch (err) {
    return surveyError(res, err, "Failed to load survey answers.");
  }
});

app.put("/api/survey/answers/:slug", (req, res) => {
  try {
    const slug = String(req.params.slug || "").trim();
    const items = Array.isArray(req.body) ? req.body : req.body?.answers;
    const saved = saveAnswersForHouse(slug, items);
    return res.json({
      ok: true,
      slug,
      ...saved,
      sections: listSections(),
      questions: listQuestions({ includeArchived: false }),
    });
  } catch (err) {
    return surveyError(res, err, "Failed to save survey answers.");
  }
});

app.get("/api/survey/status", (req, res) => {
  try {
    let slugs = [];
    if (typeof req.query.slugs === "string" && req.query.slugs.trim()) {
      slugs = req.query.slugs.split(",").map((s) => s.trim()).filter(Boolean);
    } else {
      slugs = currentHouses().houses.map((house) => house.slug);
    }
    return res.json({ statuses: houseAnswerSummaries(slugs) });
  } catch (err) {
    return surveyError(res, err, "Failed to load survey status.");
  }
});

app.get("/api/prerequisites", (_req, res) => {
  try {
    return res.json(loadPrerequisites());
  } catch (err) {
    console.error("[api] prerequisites load error:", err);
    return res.status(500).json({ error: err.message || "Failed to load prerequisites." });
  }
});

app.put("/api/prerequisites", (req, res) => {
  try {
    const saved = savePrerequisites(req.body || {});
    return res.json({ ok: true, ...saved });
  } catch (err) {
    const status = err.statusCode || 500;
    if (status >= 500) console.error("[api] prerequisites save error:", err);
    return res.status(status).json({
      error: err.message || "Failed to save prerequisites.",
      code: err.code,
    });
  }
});

app.get("/api/prerequisites/score/:slug", (req, res) => {
  try {
    const slug = String(req.params.slug || "").trim();
    const result = currentHouses();
    const house = result.houses.find((item) => item.slug === slug);
    if (!house) return res.status(404).json({ error: "House not found." });
    const config = loadPrerequisites();
    const schools = resolveSchools({ source: result.source }).schools;
    return res.json({ slug, ...scoreHouse(house, config, { schools }), config });
  } catch (err) {
    console.error("[api] prerequisites score error:", err);
    return res.status(500).json({ error: err.message || "Failed to score house." });
  }
});

function commuteError(res, err, fallback) {
  const status = err.statusCode || 500;
  if (status >= 500) console.error("[api] commute error:", err);
  return res.status(status).json({
    error: err.message || fallback,
    code: err.code,
  });
}

app.get("/api/commute/provider", (_req, res) => {
  try {
    return res.json(commuteProviderStatus());
  } catch (err) {
    return commuteError(res, err, "Failed to load commute provider status.");
  }
});

app.get("/api/commute/settings", (_req, res) => {
  try {
    return res.json({ settings: loadCommuteSettings(), provider: commuteProviderStatus() });
  } catch (err) {
    return commuteError(res, err, "Failed to load commute settings.");
  }
});

app.put("/api/commute/settings", (req, res) => {
  try {
    const settings = saveCommuteSettings(req.body?.settings || req.body || {});
    return res.json({ ok: true, settings, provider: commuteProviderStatus() });
  } catch (err) {
    return commuteError(res, err, "Failed to save commute settings.");
  }
});

app.get("/api/commute/locations", (req, res) => {
  try {
    const includeInactive =
      req.query.includeInactive === "1" ||
      req.query.includeInactive === "true" ||
      req.query.all === "1";
    return res.json({
      locations: listCommuteLocations({ includeInactive }),
      provider: commuteProviderStatus(),
    });
  } catch (err) {
    return commuteError(res, err, "Failed to load work locations.");
  }
});

app.post("/api/commute/locations", async (req, res) => {
  try {
    const location = await createCommuteLocation(req.body || {});
    return res.status(201).json({ ok: true, location });
  } catch (err) {
    return commuteError(res, err, "Failed to create work location.");
  }
});

app.put("/api/commute/locations/:id", async (req, res) => {
  try {
    const location = await updateCommuteLocation(req.params.id, req.body || {});
    return res.json({ ok: true, location });
  } catch (err) {
    return commuteError(res, err, "Failed to update work location.");
  }
});

app.delete("/api/commute/locations/:id", (req, res) => {
  try {
    const result = deleteCommuteLocation(req.params.id);
    return res.json(result);
  } catch (err) {
    return commuteError(res, err, "Failed to delete work location.");
  }
});

app.get("/api/commute/samples", (req, res) => {
  try {
    const filters = {
      ...commuteQueryFilters(req.query),
      offset: req.query.offset,
      limit: req.query.limit != null ? req.query.limit : 100,
    };
    const result = listCommuteSamples(filters);
    const format = String(req.query.format || "json").trim().toLowerCase();
    if (format === "csv") {
      // CSV export uses the filtered set without pagination.
      const all = listCommuteSamples({ ...filters, offset: 0, limit: null });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="commute-samples.csv"');
      return res.send(samplesToCsv(all.samples));
    }
    return res.json(result);
  } catch (err) {
    return commuteError(res, err, "Failed to load commute samples.");
  }
});

app.get("/api/commute/stats", (req, res) => {
  try {
    const filters = commuteQueryFilters(req.query);
    return res.json(computeCommuteStats(filters));
  } catch (err) {
    return commuteError(res, err, "Failed to load commute stats.");
  }
});

app.get("/api/commute/summary/:slug", (req, res) => {
  try {
    const slug = String(req.params.slug || "").trim();
    if (!slug) return res.status(400).json({ error: "Missing house slug." });
    return res.json(houseCommuteSummary(slug));
  } catch (err) {
    return commuteError(res, err, "Failed to load commute summary.");
  }
});

app.post("/api/commute/sample-now", async (req, res) => {
  try {
    const result = await commuteSampleNow({ force: Boolean(req.body?.force) });
    return res.json({ ok: true, ...result, provider: commuteProviderStatus() });
  } catch (err) {
    return commuteError(res, err, "Failed to run commute sample.");
  }
});

// Convenience: GET for a specific location (optional).
app.get("/api/commute/locations/:id", (req, res) => {
  try {
    const location = getCommuteLocation(req.params.id);
    if (!location) return res.status(404).json({ error: "Work location not found." });
    return res.json({ location });
  } catch (err) {
    return commuteError(res, err, "Failed to load work location.");
  }
});

function requireHouseDataToken(req, res) {
  const token = process.env.HOUSE_DATA_API_TOKEN;
  if (!token || !String(token).trim()) {
    res.status(503).json({
      error: "House data write API is disabled (HOUSE_DATA_API_TOKEN is unset).",
      code: "TOKEN_UNSET",
    });
    return false;
  }
  const auth = String(req.headers.authorization || "");
  const expected = `Bearer ${String(token).trim()}`;
  if (auth !== expected) {
    res.status(401).json({ error: "Unauthorized.", code: "UNAUTHORIZED" });
    return false;
  }
  return true;
}

function houseDataError(res, err, fallback) {
  const status = err.statusCode || 500;
  if (status >= 500) console.error("[api] house data error:", err);
  return res.status(status).json({
    error: err.message || fallback,
    code: err.code,
  });
}

app.get("/api/data/export", (req, res) => {
  try {
    const format = String(req.query.format || "json").trim().toLowerCase();
    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="houses-export.csv"');
      return res.send(exportCsv());
    }
    return res.json(exportAllData());
  } catch (err) {
    return houseDataError(res, err, "Failed to export house data.");
  }
});

app.put("/api/data/houses/:slug", (req, res) => {
  if (!requireHouseDataToken(req, res)) return;
  try {
    const slug = String(req.params.slug || "").trim();
    const house = upsertHouse(slug, req.body || {}, { actor: "api" });
    return res.json({ ok: true, house });
  } catch (err) {
    return houseDataError(res, err, "Failed to upsert house.");
  }
});

app.post("/api/data/houses/:slug/price", (req, res) => {
  if (!requireHouseDataToken(req, res)) return;
  try {
    const slug = String(req.params.slug || "").trim();
    const house = appendPricePoint(slug, req.body || {}, { actor: "api" });
    return res.json({ ok: true, house });
  } catch (err) {
    return houseDataError(res, err, "Failed to append price.");
  }
});

app.patch("/api/data/houses/:slug/status", (req, res) => {
  if (!requireHouseDataToken(req, res)) return;
  try {
    const slug = String(req.params.slug || "").trim();
    const house = patchHouseStatus(slug, req.body || {}, { actor: "api" });
    return res.json({ ok: true, house });
  } catch (err) {
    return houseDataError(res, err, "Failed to update status.");
  }
});

app.delete("/api/data/houses/:slug", (req, res) => {
  if (!requireHouseDataToken(req, res)) return;
  try {
    const slug = String(req.params.slug || "").trim();
    const house = softDeleteHouse(slug, { actor: "api" });
    return res.json({ ok: true, house });
  } catch (err) {
    return houseDataError(res, err, "Failed to delete house.");
  }
});

app.get("/api/data/houses/:slug", (req, res) => {
  try {
    const slug = String(req.params.slug || "").trim();
    const house = getHouseRow(slug, { includeDeleted: false });
    if (!house) return res.status(404).json({ error: "House not found." });
    return res.json({ house });
  } catch (err) {
    return houseDataError(res, err, "Failed to load house.");
  }
});

function start() {
  try {
    const seed = maybeSeedSurveyFromFile();
    if (seed.seeded) {
      console.log(
        `[survey] Seeded ${seed.createdQuestions?.length || 0} questions in ${
          seed.createdSections?.length || 0
        } sections from ${seed.path}`
      );
    }
  } catch (err) {
    console.error("[survey] Seed failed:", err.message || err);
  }

  try {
    const imported = maybeImportHousesFromDisk();
    if (imported.imported) {
      console.log(
        `[houses-db] Imported ${imported.houseCount} houses (${imported.pricePoints} price points) into ${getHousesDbPath()}`
      );
    } else if (imported.reason === "already_has_houses") {
      console.log(`[houses-db] Using existing DB at ${getHousesDbPath()} (${imported.houseCount} houses)`);
    }
  } catch (err) {
    console.error("[houses-db] Import failed:", err.message || err);
  }

  try {
    const schoolMerge = maybeMergeHouseSchoolAssignments();
    if (schoolMerge.updated) {
      console.log(
        `[houses-db] Merged schoolIds onto ${schoolMerge.updated} house(s) (${schoolMerge.unchanged} already complete, ${schoolMerge.missingHouses} missing)`
      );
    }
  } catch (err) {
    console.error("[houses-db] School assignment merge failed:", err.message || err);
  }

  try {
    openCommuteDb();
  } catch (err) {
    console.error("[commute] DB open failed:", err.message || err);
  }

  logAuthStartup();

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => {
    console.log(`House Tracker running at http://localhost:${port}`);
  });
  const pull = startGitPullLoop();
  const commute = startCommuteScheduler();
  const shutdown = () => {
    pull.stop();
    commute.stop();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return server;
}

if (require.main === module) {
  start();
}

module.exports = { app, start };
