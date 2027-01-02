/**
 * Survey category accordion: collapsed by default, count visible while collapsed,
 * expand + answer updates the live x/y count.
 *
 * Env:
 *   BASE_URL      – existing server to hit (skips local boot)
 *   CHROME_PATH   – Chromium/Chrome binary
 *   PORT          – preferred port when this file boots its own server
 */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { seedWideHouses } = require("../../test/fixtures/wide-houses/seed");

const CHROME =
  process.env.CHROME_PATH ||
  ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/local/bin/google-chrome"].find((p) =>
    fs.existsSync(p)
  );

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(raw) {
  return String(raw || "")
    .trim()
    .replace(/\/+$/, "");
}

async function waitForServer(origin, attempts = 50) {
  const healthUrls = [`${origin}/api/health`, `${origin}/health`];
  for (let i = 0; i < attempts; i++) {
    for (const url of healthUrls) {
      try {
        const res = await fetch(url);
        if (res.ok) return;
      } catch {
        /* retry */
      }
    }
    await sleep(150);
  }
  throw new Error(`Server at ${origin} did not become ready`);
}

describe("survey category collapse (e2e)", () => {
  let tmpRoot;
  let serverProc;
  let baseUrl;
  let browser;
  let chromium;
  let ownsServer = false;
  let apiToken = "";

  before(async () => {
    if (!CHROME) {
      throw new Error("google-chrome not found; set CHROME_PATH for survey category e2e tests");
    }
    ({ chromium } = await import("playwright-core"));

    const external = normalizeBaseUrl(process.env.BASE_URL);
    if (external) {
      baseUrl = external;
      apiToken = String(process.env.HOUSE_TRACKER_API_TOKEN || "").trim();
      await waitForServer(baseUrl);
    } else {
      ownsServer = true;
      tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ht-e2e-survey-cat-"));
      const housesDir = path.join(tmpRoot, "houses");
      seedWideHouses(housesDir);
      const port = Number(process.env.PORT) || 4200 + (process.pid % 400);
      baseUrl = `http://127.0.0.1:${port}`;
      apiToken = "e2e-survey-cat-api-token";
      serverProc = spawn(process.execPath, [path.join(__dirname, "..", "..", "server.js")], {
        cwd: path.join(__dirname, "..", ".."),
        env: {
          ...process.env,
          PORT: String(port),
          USE_SAMPLE_DATA: "false",
          HOUSES_DIR: housesDir,
          HOUSES_DB_PATH: path.join(tmpRoot, "houses.db"),
          SURVEY_DB_PATH: path.join(tmpRoot, "survey.db"),
          GIT_PULL_ENABLED: "false",
          GEOCODE_PREFETCH: "false",
          GEOCODE_CACHE_PATH: path.join(tmpRoot, "geocode.json"),
          RANKINGS_PATH: path.join(tmpRoot, "rankings.json"),
          INTEREST_PATH: path.join(tmpRoot, "interest.json"),
          GEOFENCES_PATH: path.join(tmpRoot, "geofences.json"),
          PREREQUISITES_PATH: path.join(tmpRoot, "prerequisites.json"),
          HOUSE_TRACKER_PASSWORD: "e2e-survey-cat-password",
          HOUSE_TRACKER_API_TOKEN: apiToken,
          SESSION_SECRET: "e2e-survey-cat-session-secret-32ch",
          PORTFOLIO_URL: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      let bootLog = "";
      serverProc.stdout.on("data", (d) => {
        bootLog += d;
      });
      serverProc.stderr.on("data", (d) => {
        bootLog += d;
      });

      try {
        await waitForServer(baseUrl);
      } catch (err) {
        throw new Error(`${err.message}\n${bootLog.slice(-1200)}`);
      }
    }

    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
    });
  });

  after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (ownsServer && serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await sleep(200);
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function authedContext(viewport = { width: 375, height: 844 }) {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
      userAgent: IPHONE_UA,
      hasTouch: true,
      isMobile: true,
    });
    if (apiToken) {
      await context.route("**/*", async (routeReq) => {
        const headers = {
          ...routeReq.request().headers(),
          authorization: `Bearer ${apiToken}`,
        };
        await routeReq.continue({ headers });
      });
    }
    return context;
  }

  async function api(pathname, options = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...(apiToken ? { Authorization: `Bearer ${apiToken}` } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(`${baseUrl}${pathname}`, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  it("House Details survey categories are collapsed by default with x/y count visible", async () => {
    const context = await authedContext();
    await context.addInitScript(() => {
      try {
        sessionStorage.clear();
      } catch {
        /* ignore */
      }
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/#survey-section`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForFunction(() => {
      const select = document.querySelector("#house-select");
      const empty = document.querySelector("#empty:not(.hidden)");
      return Boolean((select && select.options.length > 0 && select.value) || empty);
    }, { timeout: 10000 });
    await page.waitForSelector("#fill-question-list .survey-section-toggle", { timeout: 10000 });

    const state = await page.evaluate(() => {
      const sections = [...document.querySelectorAll("#fill-question-list .survey-section-fill")];
      return sections.map((section) => {
        const toggle = section.querySelector(".survey-section-toggle");
        const progress = section.querySelector(".survey-section-progress");
        const body = section.querySelector(".survey-section-body");
        const rect = toggle?.getBoundingClientRect();
        return {
          title: toggle?.querySelector(".survey-section-title")?.textContent?.trim() || "",
          ariaExpanded: toggle?.getAttribute("aria-expanded"),
          progress: progress?.textContent?.trim() || "",
          bodyHidden: body?.hasAttribute("hidden") ?? true,
          isCollapsed: section.classList.contains("is-collapsed"),
          toggleHeight: rect ? Math.round(rect.height) : 0,
        };
      });
    });

    assert.ok(state.length > 0, "expected at least one survey category");
    for (const section of state) {
      assert.equal(section.ariaExpanded, "false", `${section.title} should start collapsed`);
      assert.equal(section.bodyHidden, true, `${section.title} body should be hidden`);
      assert.equal(section.isCollapsed, true);
      assert.match(section.progress, /^\d+\/\d+ answered$/);
      assert.ok(section.toggleHeight >= 44, `${section.title} toggle height ${section.toggleHeight} < 44`);
    }

    const portfolio = await page.locator(".portfolio-link").textContent();
    assert.match(String(portfolio || ""), /Portfolio/);
    await context.close();
  });

  it("expanding a category then answering updates the collapsed count live", async () => {
    const created = await api("/api/survey/questions", {
      method: "POST",
      body: JSON.stringify({
        text: `Category collapse e2e ${Date.now()}`,
        type: "short_text",
        title: "Collapse e2e note",
      }),
    });
    assert.ok(created.res.ok || created.res.status === 201, created.data.error || "create question failed");
    const question = created.data.question;
    assert.ok(question?.id);

    const houses = await api("/api/houses");
    const slug = houses.data.houses?.[0]?.slug || "123-maple-demo-st-dallas-tx";

    const context = await authedContext();
    await context.addInitScript(() => {
      try {
        sessionStorage.clear();
      } catch {
        /* ignore */
      }
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/?house=${encodeURIComponent(slug)}#survey-section`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await page.waitForSelector(`#fill-question-list .survey-card[data-id="${question.id}"]`, {
      state: "attached",
      timeout: 10000,
    });

    const before = await page.evaluate((id) => {
      const card = document.querySelector(`#fill-question-list .survey-card[data-id="${CSS.escape(id)}"]`);
      const section = card?.closest(".survey-section");
      const progress = section?.querySelector(".survey-section-progress")?.textContent?.trim() || "";
      const match = progress.match(/^(\d+)\/(\d+) answered$/);
      return {
        progress,
        answered: match ? Number(match[1]) : null,
        total: match ? Number(match[2]) : null,
        sectionId: section?.dataset.sectionId || "",
      };
    }, question.id);
    assert.ok(before.answered != null, `bad progress text: ${before.progress}`);

    // Expand category — questions stay hidden until the section opens.
    await page.evaluate((id) => {
      const card = document.querySelector(`#fill-question-list .survey-card[data-id="${CSS.escape(id)}"]`);
      card?.closest(".survey-section")?.querySelector(".survey-section-toggle")?.click();
    }, question.id);
    await page.waitForSelector(
      `#fill-question-list .survey-card[data-id="${question.id}"]`,
      { state: "visible", timeout: 5000 }
    );

    const expandedMeta = await page.evaluate((id) => {
      const card = document.querySelector(`#fill-question-list .survey-card[data-id="${CSS.escape(id)}"]`);
      const section = card?.closest(".survey-section");
      const toggle = section?.querySelector(".survey-section-toggle");
      return {
        ariaExpanded: toggle?.getAttribute("aria-expanded"),
        bodyHidden: section?.querySelector(".survey-section-body")?.hasAttribute("hidden") ?? true,
      };
    }, question.id);
    assert.equal(expandedMeta.ariaExpanded, "true");
    assert.equal(expandedMeta.bodyHidden, false);

    // Expand the question card and answer it.
    await page.click(`#fill-question-list .survey-card[data-id="${question.id}"] .survey-collapse-toggle`);
    const answerValue = `e2e-answered-${Date.now()}`;
    await page.fill(
      `#fill-question-list .survey-card[data-id="${question.id}"] .survey-answer-control input.survey-input`,
      answerValue
    );
    await sleep(200);

    const afterExpand = await page.evaluate((id) => {
      const card = document.querySelector(`#fill-question-list .survey-card[data-id="${CSS.escape(id)}"]`);
      const section = card?.closest(".survey-section");
      return section?.querySelector(".survey-section-progress")?.textContent?.trim() || "";
    }, question.id);
    const afterMatch = afterExpand.match(/^(\d+)\/(\d+) answered$/);
    assert.ok(afterMatch, `progress missing after answer: ${afterExpand}`);
    assert.equal(Number(afterMatch[1]), before.answered + 1);
    assert.equal(Number(afterMatch[2]), before.total);

    // Collapse again — count must remain visible on the header.
    await page.evaluate((id) => {
      const card = document.querySelector(`#fill-question-list .survey-card[data-id="${CSS.escape(id)}"]`);
      card?.closest(".survey-section")?.querySelector(".survey-section-toggle")?.click();
    }, question.id);
    await sleep(150);

    const collapsed = await page.evaluate((sectionId) => {
      const section = document.querySelector(
        `#fill-question-list .survey-section-fill[data-section-id="${CSS.escape(sectionId)}"]`
      );
      const toggle = section?.querySelector(".survey-section-toggle");
      return {
        ariaExpanded: toggle?.getAttribute("aria-expanded"),
        progress: section?.querySelector(".survey-section-progress")?.textContent?.trim() || "",
        bodyHidden: section?.querySelector(".survey-section-body")?.hasAttribute("hidden") ?? true,
      };
    }, before.sectionId);

    assert.equal(collapsed.ariaExpanded, "false");
    assert.equal(collapsed.bodyHidden, true);
    assert.equal(collapsed.progress, afterExpand);

    await context.close();
  });

  it("Setup survey builder categories are collapsed by default with question counts", async () => {
    const context = await authedContext();
    await context.addInitScript(() => {
      try {
        sessionStorage.clear();
      } catch {
        /* ignore */
      }
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/setup?tab=survey`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector("#edit-question-list .survey-section-toggle", { timeout: 10000 });

    const state = await page.evaluate(() => {
      const sections = [...document.querySelectorAll("#edit-question-list .survey-section")];
      return sections.map((section) => {
        const toggle = section.querySelector(".survey-section-toggle");
        return {
          title: toggle?.querySelector(".survey-section-title")?.textContent?.trim() || "",
          ariaExpanded: toggle?.getAttribute("aria-expanded"),
          progress: section.querySelector(".survey-section-progress")?.textContent?.trim() || "",
          bodyHidden: section.querySelector(".survey-section-body")?.hasAttribute("hidden") ?? true,
        };
      });
    });

    assert.ok(state.length > 0, "expected builder categories");
    for (const section of state) {
      assert.equal(section.ariaExpanded, "false", `${section.title} should start collapsed`);
      assert.equal(section.bodyHidden, true);
      assert.match(section.progress, /^\d+ questions?$/);
    }

    const portfolio = await page.locator(".portfolio-link").textContent();
    assert.match(String(portfolio || ""), /Portfolio/);
    await context.close();
  });
});
