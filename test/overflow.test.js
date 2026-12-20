const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { seedWideHouses } = require("./fixtures/wide-houses/seed");

const WIDTHS = [320, 375, 430];
const EXTRA_HOME_WIDTHS = [360, 390, 414, 768, 1280];
const PAGES = ["/", "/map", "/rankings", "/setup", "/commute", "/loan-calculator", "/manage", "/about"];
const CHROME =
  process.env.CHROME_PATH ||
  ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/local/bin/google-chrome"].find((p) =>
    fs.existsSync(p)
  );

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(port, attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error(`Server on ${port} did not become ready`);
}

describe("responsive overflow (Playwright)", () => {
  let tmpRoot;
  let serverProc;
  let port;
  let browser;
  let chromium;

  before(async () => {
    if (!CHROME) {
      throw new Error("google-chrome not found; set CHROME_PATH for overflow tests");
    }
    ({ chromium } = await import("playwright-core"));

    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ht-overflow-"));
    const housesDir = path.join(tmpRoot, "houses");
    seedWideHouses(housesDir);
    const dbPath = path.join(tmpRoot, "houses.db");
    port = 4100 + (process.pid % 400);

    serverProc = spawn(
      process.execPath,
      [path.join(__dirname, "..", "server.js")],
      {
        cwd: path.join(__dirname, ".."),
        env: {
          ...process.env,
          PORT: String(port),
          USE_SAMPLE_DATA: "false",
          HOUSES_DIR: housesDir,
          HOUSES_DB_PATH: dbPath,
          SURVEY_DB_PATH: path.join(tmpRoot, "survey.db"),
          GIT_PULL_ENABLED: "false",
          GEOCODE_PREFETCH: "false",
          GEOCODE_CACHE_PATH: path.join(tmpRoot, "geocode.json"),
          RANKINGS_PATH: path.join(tmpRoot, "rankings.json"),
          INTEREST_PATH: path.join(tmpRoot, "interest.json"),
          GEOFENCES_PATH: path.join(tmpRoot, "geofences.json"),
          PREREQUISITES_PATH: path.join(tmpRoot, "prerequisites.json"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    let bootLog = "";
    serverProc.stdout.on("data", (d) => {
      bootLog += d;
    });
    serverProc.stderr.on("data", (d) => {
      bootLog += d;
    });

    try {
      await waitForServer(port);
    } catch (err) {
      throw new Error(`${err.message}\n${bootLog.slice(-1200)}`);
    }

    const health = await fetch(`http://127.0.0.1:${port}/api/houses`).then((r) => r.json());
    assert.ok((health.houses || []).length >= 20, "fixture should load 20+ houses");

    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
    });
  });

  after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await sleep(200);
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  for (const width of WIDTHS) {
    for (const pagePath of PAGES) {
      it(`${pagePath} has no horizontal page overflow at ${width}px`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: 844 },
          deviceScaleFactor: 1,
        });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${port}${pagePath}`, {
          waitUntil: "domcontentloaded",
          timeout: 30000,
        });
        await page.waitForLoadState("networkidle").catch(() => {});
        await sleep(500);
        if (pagePath === "/") {
          await page.waitForFunction(() => {
            const select = document.querySelector("#house-select");
            return Boolean(select && select.options.length > 0 && select.value);
          }, { timeout: 8000 });
          await page.waitForSelector("#metrics .metric", { timeout: 8000 });
          await sleep(700);
        }

        const metrics = await page.evaluate(() => {
          const doc = document.documentElement;
          const body = document.body;
          // Prefer layout overflow (excluding transient compositor/scrollbar quirks).
          const scrollWidth = Math.max(doc.scrollWidth, body.scrollWidth);
          return {
            scrollWidth,
            clientWidth: doc.clientWidth,
            innerWidth: window.innerWidth,
          };
        });
        assert.ok(
          metrics.scrollWidth <= metrics.innerWidth + 1,
          `${pagePath} @ ${width}px overflow: scrollWidth=${metrics.scrollWidth} innerWidth=${metrics.innerWidth}`
        );
        await context.close();
      });
    }
  }

  for (const width of EXTRA_HOME_WIDTHS) {
    it(`/ has no horizontal page overflow at ${width}px (extra audit)`, async () => {
      const context = await browser.newContext({
        viewport: { width, height: width >= 768 ? 900 : 844 },
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.waitForLoadState("networkidle").catch(() => {});
      await page.waitForFunction(() => {
        const select = document.querySelector("#house-select");
        return Boolean(select && select.options.length > 0 && select.value);
      }, { timeout: 8000 });
      await page.waitForSelector("#metrics .metric", { timeout: 8000 });
      await sleep(500);
      const metrics = await page.evaluate(() => ({
        scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        innerWidth: window.innerWidth,
      }));
      assert.ok(
        metrics.scrollWidth <= metrics.innerWidth + 1,
        `/ @ ${width}px overflow: scrollWidth=${metrics.scrollWidth} innerWidth=${metrics.innerWidth}`
      );
      await context.close();
    });
  }

  it("House Details survey fill does not reload on same-house select change", async () => {
    // Smoke: dashboard.js must skip surveyFillApi.loadHouse when slug is unchanged
    // (full persistence coverage lives in survey-ui.test.js Playwright suite).
    const dashboard = fs.readFileSync(path.join(__dirname, "..", "public/js/dashboard.js"), "utf8");
    const fill = fs.readFileSync(path.join(__dirname, "..", "public/js/survey-fill.js"), "utf8");
    assert.match(dashboard, /getSlug\(\)\s*===\s*house\.slug/);
    assert.match(fill, /scheduleAutoSave/);
    assert.match(fill, /await flushPending/);
  });

  it("House Details sticky section nav highlights Schools while scrolled", async () => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
    await page.waitForSelector("#section-schools", { timeout: 5000 });

    const tocTopBefore = await page.evaluate(() => {
      const side = document.querySelector(".details-side");
      return side ? side.getBoundingClientRect().top : null;
    });
    assert.ok(tocTopBefore != null);

    await page.evaluate(() => {
      document.querySelector("#section-schools")?.scrollIntoView({ block: "start" });
    });
    await sleep(800);

    const state = await page.evaluate(() => {
      const side = document.querySelector(".details-side");
      const active = document.querySelector("#details-toc a.is-active, #details-toc a[aria-current='true']");
      const header = document.querySelector(".site-header");
      return {
        tocTop: side?.getBoundingClientRect().top ?? null,
        headerBottom: header?.getBoundingClientRect().bottom ?? null,
        activeSection: active?.dataset?.section || null,
        tocVisible: side ? side.getBoundingClientRect().bottom > 0 : false,
      };
    });

    assert.equal(state.activeSection, "schools");
    assert.ok(state.tocVisible, "section nav should remain visible while scrolled");
    assert.ok(
      state.tocTop != null && state.headerBottom != null && state.tocTop >= state.headerBottom - 2,
      `sticky toc should sit below header (tocTop=${state.tocTop}, headerBottom=${state.headerBottom})`
    );
    await context.close();
  });
});
