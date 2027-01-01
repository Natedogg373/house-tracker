/**
 * No horizontal overflow at iPhone + desktop widths.
 *
 * Env:
 *   BASE_URL      – existing server to hit (skips local boot). Compatible with a
 *                   future /house base path, e.g. http://127.0.0.1:3000/house
 *   CHROME_PATH   – Chromium/Chrome binary (default: common system paths)
 *   PORT          – preferred port when this file boots its own server
 */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { seedWideHouses } = require("../../test/fixtures/wide-houses/seed");

const WIDTHS = [320, 375, 390, 430, 1280];
const ROUTES = [
  { path: "/", ready: "home" },
  { path: "/map", ready: "map" },
  { path: "/rankings", ready: "rankings" },
  { path: "/setup", ready: "setup" },
  { path: "/setup?tab=prerequisites", ready: "setup" },
  { path: "/setup?tab=survey", ready: "setup" },
  { path: "/commute", ready: "commute" },
  { path: "/loan-calculator", ready: "loan" },
  { path: "/manage", ready: "manage" },
  { path: "/manage?tab=add", ready: "manage" },
  { path: "/manage?tab=graveyard", ready: "manage" },
  { path: "/about", ready: "about" },
  { path: "/add", ready: "manage" },
  { path: "/graveyard", ready: "manage" },
  { path: "/prerequisites", ready: "setup" },
  { path: "/survey", ready: "setup" },
  { path: "/survey/fill", ready: "home" },
  { path: "/login", ready: "login" },
];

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

async function waitForRoute(page, ready) {
  if (ready === "home") {
    await page
      .waitForFunction(() => {
        const select = document.querySelector("#house-select");
        const empty = document.querySelector("#empty:not(.hidden)");
        return Boolean((select && select.options.length > 0 && select.value) || empty);
      }, { timeout: 10000 })
      .catch(() => {});
    await page.waitForSelector("#metrics .metric, #empty:not(.hidden), .login-main, h1", { timeout: 8000 }).catch(() => {});
    await sleep(400);
    return;
  }
  if (ready === "login") {
    await page.waitForSelector(".login-main, #house-select, h1", { timeout: 8000 }).catch(() => {});
    return;
  }
  if (ready === "map") {
    await page.waitForSelector(".full-map, #map, .map-layout", { timeout: 8000 }).catch(() => {});
    await sleep(500);
    return;
  }
  if (ready === "loan") {
    await page.waitForSelector(".loan-calculator-page, #loan-schedule-body", { timeout: 8000 }).catch(() => {});
    await sleep(300);
    return;
  }
  if (ready === "commute") {
    await page.waitForSelector(".commute-page, .commute-table", { timeout: 8000 }).catch(() => {});
    await sleep(300);
    return;
  }
  if (ready === "rankings") {
    await page.waitForSelector(".rank-card, .rank-placeholder, .rankings-intro", { timeout: 8000 }).catch(() => {});
    return;
  }
  await page.waitForSelector("main, h1", { timeout: 8000 }).catch(() => {});
}

function measureOverflowScript() {
  return () => {
    const vw = window.innerWidth;
    const doc = document.documentElement;
    const body = document.body;
    const scrollWidth = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0);

    const SCROLL_OWNERS = new Set([
      "auto",
      "scroll",
      "overlay",
    ]);

    function isInsideIntentionalXScroll(el) {
      let node = el;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        if (SCROLL_OWNERS.has(style.overflowX) || SCROLL_OWNERS.has(style.overflow)) {
          // Leaflet tiles / map panes intentionally extend past the map box.
          if (
            node.classList?.contains("leaflet-container") ||
            node.classList?.contains("leaflet-map-pane") ||
            node.classList?.contains("house-carousel-track") ||
            node.classList?.contains("details-toc") ||
            node.classList?.contains("table-scroll") ||
            node.classList?.contains("loan-table-scroll")
          ) {
            return true;
          }
          // Generic overflow-x scroll wrappers also count.
          if (node.scrollWidth > node.clientWidth + 1) return true;
        }
        node = node.parentElement;
      }
      return false;
    }

    const offenders = [];
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) continue;
      if (isInsideIntentionalXScroll(el)) continue;
      // Fixed/sticky nav panels that open as overlays are allowed to be full-bleed.
      if (el.closest?.(".leaflet-pane, .leaflet-control-container, .leaflet-proxy")) continue;

      const right = rect.right;
      if (right > vw + 1) {
        const cls =
          el.className && typeof el.className === "string"
            ? `.${el.className.trim().split(/\s+/).slice(0, 3).join(".")}`
            : "";
        const id = el.id ? `#${el.id}` : "";
        offenders.push({
          sel: `${el.tagName.toLowerCase()}${id}${cls}`.slice(0, 140),
          right: Math.round(right * 10) / 10,
          left: Math.round(rect.left * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
          overflowPx: Math.round((right - vw) * 10) / 10,
        });
      }
    }
    offenders.sort((a, b) => b.overflowPx - a.overflowPx);
    return {
      scrollWidth,
      innerWidth: vw,
      pageOverflow: scrollWidth > vw + 1,
      offenders: offenders.slice(0, 15),
      offenderCount: offenders.length,
      hasPortfolio: Boolean(document.querySelector(".portfolio-link")),
      portfolioText: document.querySelector(".portfolio-link")?.textContent?.trim() || "",
    };
  };
}

describe("no horizontal overflow (e2e)", () => {
  let tmpRoot;
  let serverProc;
  let baseUrl;
  let browser;
  let chromium;
  let ownsServer = false;
  let apiToken = "";

  before(async () => {
    if (!CHROME) {
      throw new Error("google-chrome not found; set CHROME_PATH for overflow e2e tests");
    }
    ({ chromium } = await import("playwright-core"));

    const external = normalizeBaseUrl(process.env.BASE_URL);
    if (external) {
      baseUrl = external;
      apiToken = String(process.env.HOUSE_TRACKER_API_TOKEN || "").trim();
      await waitForServer(baseUrl);
    } else {
      ownsServer = true;
      tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ht-e2e-overflow-"));
      const housesDir = path.join(tmpRoot, "houses");
      seedWideHouses(housesDir);
      const port = Number(process.env.PORT) || 4100 + (process.pid % 400);
      baseUrl = `http://127.0.0.1:${port}`;

      // Gate on + machine token: pages use Bearer auth; /login stays reachable
      // without a portfolio redirect so we can audit the built-in login UI.
      apiToken = "e2e-overflow-api-token";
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
          HOUSE_TRACKER_PASSWORD: "e2e-overflow-password",
          HOUSE_TRACKER_API_TOKEN: apiToken,
          SESSION_SECRET: "e2e-overflow-session-secret-32chars",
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

  for (const width of WIDTHS) {
    for (const route of ROUTES) {
      it(`${route.path} has no horizontal overflow at ${width}px`, async () => {
        const isLogin = route.path === "/login" || route.path.startsWith("/login?");
        const context = await browser.newContext({
          viewport: { width, height: width >= 768 ? 900 : 844 },
          deviceScaleFactor: width <= 430 ? 2 : 1,
          userAgent: width <= 430 ? IPHONE_UA : undefined,
          hasTouch: width <= 430,
          isMobile: width <= 430,
        });
        // Attach the machine token to document + XHR/fetch so the password gate
        // does not 401 /api calls from page scripts (Secure cookies are HTTP-only
        // incompatible on plain http://127.0.0.1).
        if (!isLogin && apiToken) {
          await context.route("**/*", async (routeReq) => {
            const headers = {
              ...routeReq.request().headers(),
              authorization: `Bearer ${apiToken}`,
            };
            await routeReq.continue({ headers });
          });
        }
        const page = await context.newPage();
        const target = `${baseUrl}${route.path}`;
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForLoadState("networkidle").catch(() => {});
        await waitForRoute(page, route.ready);

        // Open the hamburger once on a representative mobile width to catch nav overflow.
        if (width === 375 && route.path === "/") {
          const toggle = page.locator(".nav-toggle");
          if (await toggle.isVisible().catch(() => false)) {
            await toggle.click();
            await sleep(200);
          }
        }

        const metrics = await page.evaluate(measureOverflowScript());

        assert.equal(
          metrics.hasPortfolio,
          true,
          `${route.path} @ ${width}px missing ← Portfolio link`
        );
        assert.match(metrics.portfolioText, /Portfolio/);

        assert.ok(
          !metrics.pageOverflow,
          `${route.path} @ ${width}px page overflow: scrollWidth=${metrics.scrollWidth} innerWidth=${metrics.innerWidth}`
        );
        assert.equal(
          metrics.offenderCount,
          0,
          `${route.path} @ ${width}px element overflow:\n${metrics.offenders
            .map((o) => `  ${o.sel} right=${o.right} (+${o.overflowPx}px)`)
            .join("\n")}`
        );

        await context.close();
      });
    }
  }
});
