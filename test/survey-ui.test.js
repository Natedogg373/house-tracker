const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");

process.env.GIT_PULL_ENABLED = "false";
process.env.USE_SAMPLE_DATA = "true";
process.env.GEOCODE_PREFETCH = "false";
process.env.GEOCODE_CACHE_PATH = path.join(os.tmpdir(), `geocode-survey-ui-${process.pid}.json`);
process.env.RANKINGS_PATH = path.join(os.tmpdir(), `rankings-survey-ui-${process.pid}.json`);
process.env.INTEREST_PATH = path.join(os.tmpdir(), `interest-survey-ui-${process.pid}.json`);
process.env.GEOFENCES_PATH = path.join(os.tmpdir(), `geofences-survey-ui-${process.pid}.json`);
process.env.SURVEY_DB_PATH = path.join(os.tmpdir(), `survey-ui-${process.pid}.db`);
delete process.env.HOUSE_TRACKER_WEBHOOK_URL;
delete process.env.HOUSE_TRACKER_WEBHOOK_AUTH;
delete process.env.HOUSE_TRACKER_PASSWORD;

const { app } = require("../server");
const { resetSurveyDb, closeSurveyDb } = require("../lib/survey");

const CHROME =
  process.env.CHROME_PATH ||
  ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/local/bin/google-chrome"].find((p) =>
    fs.existsSync(p)
  );

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function jsonRequest(port, pathname, options = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

describe("survey expand UI helpers", () => {
  it("renders a dual short/full title collapse toggle", async () => {
    const shared = await import(pathToFileURL(path.join(root, "public/js/survey-shared.js")).href);
    const html = shared.collapseToggleHtml(
      { title: "Kitchen space", text: "How good is the kitchen space and layout?" },
      { expanded: false, trailingHtml: '<span class="survey-answer-status">Unanswered</span>' }
    );
    assert.match(html, /survey-title-short[^>]*>Kitchen space</);
    assert.match(html, /survey-title-full[^>]*>How good is the kitchen space and layout\?</);
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /survey-answer-status/);
    assert.doesNotMatch(html, /survey-card-index/);
    assert.doesNotMatch(html, /Answer type|Section name/i);
  });

  it("renders a category section toggle collapsed by default with count slot", async () => {
    const shared = await import(pathToFileURL(path.join(root, "public/js/survey-shared.js")).href);
    const html = shared.sectionToggleHtml({
      title: "Seller & History",
      progressHtml: `<p class="survey-section-progress" aria-label="1 of 4 answered">1/4 answered</p>`,
      expanded: false,
    });
    assert.match(html, /survey-section-toggle/);
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /Seller &amp; History|Seller & History/);
    assert.match(html, /1\/4 answered/);
    assert.match(html, /survey-collapse-chevron/);
    assert.equal(shared.sectionStorageKey(null), shared.OTHER_SECTION_KEY);
    assert.equal(shared.sectionStorageKey("abc"), "abc");
  });

  it("renders rating answers as radio pills with clear", async () => {
    const shared = await import(pathToFileURL(path.join(root, "public/js/survey-shared.js")).href);
    const html = shared.answerControlHtml(
      { id: "q1", type: "rating", config: { maxRating: 5 } },
      3,
      { name: "q-q1" }
    );
    assert.match(html, /role="radiogroup"/);
    assert.match(html, /rating-pills/);
    assert.match(html, /type="radio"[^>]*value="1"/);
    assert.match(html, /type="radio"[^>]*value="5"/);
    assert.match(html, /value="3"[^>]*checked|checked[^>]*value="3"/);
    assert.match(html, /data-clear="q-q1"/);
    assert.doesNotMatch(html, /rating-bubble|type="hidden"/);
  });

  it("reads rating values from checked radio inputs", async () => {
    globalThis.CSS = globalThis.CSS || { escape: (value) => String(value).replace(/"/g, '\\"') };
    const shared = await import(pathToFileURL(path.join(root, "public/js/survey-shared.js")).href);
    const rootEl = {
      querySelector(sel) {
        if (String(sel).includes(":checked")) return this._checked || null;
        return null;
      },
      _checked: { value: "4" },
    };
    assert.equal(shared.readAnswerValue(rootEl, { id: "r1", type: "rating" }), 4);
    rootEl._checked = null;
    assert.equal(shared.readAnswerValue(rootEl, { id: "r1", type: "rating" }), null);
  });

  it("fill/setup/details JS keep expanded body free of type/section display rows", () => {
    const fill = fs.readFileSync(path.join(root, "public/js/survey-fill.js"), "utf8");
    const setup = fs.readFileSync(path.join(root, "public/js/survey-edit.js"), "utf8");
    const setupPage = fs.readFileSync(path.join(root, "public/js/setup.js"), "utf8");
    const dashboard = fs.readFileSync(path.join(root, "public/js/dashboard.js"), "utf8");
    const css = fs.readFileSync(path.join(root, "public/css/styles.css"), "utf8");

    assert.match(fill, /collapseToggleHtml/);
    assert.doesNotMatch(fill, /survey-card-index/);
    assert.doesNotMatch(fill, /survey-question-title/);

    assert.match(setup, /collapseToggleHtml/);
    assert.doesNotMatch(setup, /survey-type-hint/);
    assert.match(setupPage, /initSurveyEdit/);

    assert.match(dashboard, /initSurveyFill/);
    assert.doesNotMatch(dashboard, /survey-answer-meta/);
    assert.doesNotMatch(dashboard, /survey-answer-question/);

    assert.match(css, /prefers-reduced-motion/);
    assert.match(css, /survey-title-short/);
    assert.match(css, /survey-title-full/);
    assert.match(css, /rating-pills/);
    assert.match(css, /\.survey-section-toggle/);
    assert.match(css, /min-height:\s*44px/);
    assert.match(fill, /survey-section-toggle|sectionToggleHtml/);
    assert.match(fill, /SECTION_EXPANDED_STORAGE_KEY|expanded-sections/);
    assert.match(setup, /survey-section-toggle|sectionToggleHtml/);
  });

  it("dashboard skips survey reload when the selected house slug is unchanged", () => {
    const dashboard = fs.readFileSync(path.join(root, "public/js/dashboard.js"), "utf8");
    assert.match(dashboard, /setInterval\(\s*load\s*,\s*30000\s*\)/);
    assert.match(
      dashboard,
      /surveyFillApi\.getSlug\(\)\s*===\s*house\.slug/
    );
    assert.match(dashboard, /if\s*\(\s*surveyFillApi\s*&&\s*surveyFillApi\.getSlug\(\)\s*===\s*house\.slug\s*\)\s*return/);
  });

  it("survey-fill auto-saves on input/change, coalesces saves, and flushes on house switch / hide", () => {
    const fill = fs.readFileSync(path.join(root, "public/js/survey-fill.js"), "utf8");
    assert.match(fill, /AUTO_SAVE_MS\s*=\s*600/);
    assert.match(fill, /scheduleAutoSave/);
    assert.match(fill, /addEventListener\(\s*["']input["']/);
    assert.match(fill, /addEventListener\(\s*["']change["']/);
    assert.match(fill, /saveQueued/);
    assert.match(fill, /editEpoch/);
    assert.match(fill, /keepalive/);
    assert.match(fill, /visibilitychange/);
    assert.match(fill, /pagehide/);
    assert.match(fill, /flushPending/);
    assert.match(fill, /requestedSlug\s*!==\s*nextSlug/);
    assert.match(fill, /await flushPending/);
    assert.match(fill, /Saving…/);
    assert.match(fill, /Answers saved\./);
  });
});

describe("survey fill persistence (Playwright)", () => {
  let server;
  let port;
  let dbPath;
  let browser;
  let chromium;

  before(async () => {
    if (!CHROME) {
      throw new Error("google-chrome not found; set CHROME_PATH for survey UI persistence tests");
    }
    ({ chromium } = await import("playwright-core"));
    dbPath = path.join(os.tmpdir(), `survey-ui-pw-${process.pid}.db`);
    process.env.SURVEY_DB_PATH = dbPath;
    resetSurveyDb(dbPath);
    server = http.createServer(app);
    port = await listen(server);
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  });

  after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (server) server.close();
    closeSurveyDb();
    if (dbPath) fs.rmSync(dbPath, { force: true });
  });

  async function seedShortTextQuestion() {
    const created = await jsonRequest(port, "/api/survey/questions", {
      method: "POST",
      body: JSON.stringify({
        text: `Any notes from the visit? ${Date.now()}-${Math.random().toString(16).slice(2)}`,
        type: "short_text",
        title: "Visit notes",
      }),
    });
    assert.equal(created.res.status, 201);
    return created.data.question;
  }

  async function openHouseDetails(page, slug) {
    await page.goto(`http://127.0.0.1:${port}/?house=${encodeURIComponent(slug)}#survey-section`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await page.waitForFunction(() => {
      const select = document.querySelector("#house-select");
      return Boolean(select && select.options.length > 0 && select.value);
    }, { timeout: 10000 });
    await page.waitForSelector("#fill-question-list .survey-section-toggle", { timeout: 10000 });
  }

  async function expandSectionForQuestion(page, questionId) {
    await page.evaluate((id) => {
      const card = document.querySelector(`#fill-question-list .survey-card[data-id="${CSS.escape(id)}"]`);
      const section = card?.closest(".survey-section");
      const toggle = section?.querySelector(".survey-section-toggle");
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
    }, questionId);
    await page.waitForSelector(
      `#fill-question-list .survey-card[data-id="${questionId}"]`,
      { state: "visible", timeout: 5000 }
    );
  }

  it("same-house re-render does not wipe draft answers or collapse open cards", async () => {
    const question = await seedShortTextQuestion();
    const slug = "123-maple-demo-st-dallas-tx";
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await openHouseDetails(page, slug);
    await expandSectionForQuestion(page, question.id);

    await page.click(`#fill-question-list .survey-card[data-id="${question.id}"] .survey-collapse-toggle`);
    await page.waitForSelector(
      `#fill-question-list .survey-card[data-id="${question.id}"].is-expanded .answer-notes`,
      { timeout: 5000 }
    );
    const draft = `unsaved draft ${Date.now()}`;
    const answerInput = `#fill-question-list .survey-card[data-id="${question.id}"] .survey-answer-control input.survey-input`;
    await page.fill(answerInput, draft);

    // Simulate the 30s poll path: re-select the same house (renderHouse → renderSurveySection).
    await page.evaluate(() => {
      const select = document.querySelector("#house-select");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await sleep(400);

    const state = await page.evaluate((id) => {
      const card = document.querySelector(`#fill-question-list .survey-card[data-id="${CSS.escape(id)}"]`);
      const input = card?.querySelector(".survey-answer-control input.survey-input");
      return {
        expanded: card?.classList.contains("is-expanded") || false,
        value: input?.value || "",
      };
    }, question.id);

    assert.equal(state.expanded, true, "open card should stay expanded after same-house re-render");
    assert.equal(state.value, draft, "draft answers must not be wiped by same-house reload");
    await context.close();
  });

  it("auto-save persists answers via PUT after input", async () => {
    const question = await seedShortTextQuestion();
    const slug = "123-maple-demo-st-dallas-tx";
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

    const putPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "PUT" &&
        res.url().includes(`/api/survey/answers/${slug}`) &&
        res.ok(),
      { timeout: 10000 }
    );

    await openHouseDetails(page, slug);
    await expandSectionForQuestion(page, question.id);
    await page.click(`#fill-question-list .survey-card[data-id="${question.id}"] .survey-collapse-toggle`);
    const value = `auto-saved ${Date.now()}`;
    await page.fill(
      `#fill-question-list .survey-card[data-id="${question.id}"] .survey-answer-control input.survey-input`,
      value
    );

    const putRes = await putPromise;
    assert.equal(putRes.status(), 200);

    await sleep(200);
    const loaded = await jsonRequest(port, `/api/survey/answers/${slug}`);
    const answer = (loaded.data.answers || []).find((a) => a.questionId === question.id);
    assert.ok(answer, "answer row should exist after auto-save");
    assert.equal(answer.value, value);
    await context.close();
  });

  it("switching houses flushes unsaved edits for the previous house before loading the next", async () => {
    const question = await seedShortTextQuestion();
    const slugA = "123-maple-demo-st-dallas-tx";
    const slugB = "456-oak-sample-ave-richardson-tx";
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await openHouseDetails(page, slugA);
    await expandSectionForQuestion(page, question.id);

    await page.click(`#fill-question-list .survey-card[data-id="${question.id}"] .survey-collapse-toggle`);
    const value = `flush-on-switch ${Date.now()}`;

    // Switch before the 600ms debounce fires — loadHouse must flush first.
    const putPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "PUT" &&
        res.url().includes(`/api/survey/answers/${slugA}`) &&
        res.ok(),
      { timeout: 10000 }
    );
    await page.fill(
      `#fill-question-list .survey-card[data-id="${question.id}"] .survey-answer-control input.survey-input`,
      value
    );
    await page.selectOption("#house-select", slugB);
    await putPromise;

    await page.waitForFunction(
      (slug) => document.querySelector("#house-select")?.value === slug,
      slugB,
      { timeout: 5000 }
    );

    const loaded = await jsonRequest(port, `/api/survey/answers/${slugA}`);
    const answer = (loaded.data.answers || []).find((a) => a.questionId === question.id);
    assert.ok(answer, "previous house answers should be flushed before switch");
    assert.equal(answer.value, value);
    await context.close();
  });
});
