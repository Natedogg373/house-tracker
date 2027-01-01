const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.GIT_PULL_ENABLED = "false";
process.env.USE_SAMPLE_DATA = "true";
process.env.GEOCODE_PREFETCH = "false";
process.env.GEOCODE_CACHE_PATH = path.join(os.tmpdir(), `geocode-auth-${process.pid}.json`);
process.env.RANKINGS_PATH = path.join(os.tmpdir(), `rankings-auth-${process.pid}.json`);
process.env.INTEREST_PATH = path.join(os.tmpdir(), `interest-auth-${process.pid}.json`);
process.env.GEOFENCES_PATH = path.join(os.tmpdir(), `geofences-auth-${process.pid}.json`);
process.env.SURVEY_DB_PATH = path.join(os.tmpdir(), `survey-auth-${process.pid}.db`);
delete process.env.HOUSE_TRACKER_WEBHOOK_URL;
delete process.env.HOUSE_TRACKER_WEBHOOK_AUTH;
delete process.env.HOUSE_TRACKER_PASSWORD;
delete process.env.SESSION_SECRET;
delete process.env.HOUSE_TRACKER_API_TOKEN;
delete process.env.PORTFOLIO_URL;

const { app } = require("../server");
const {
  COOKIE_NAME,
  MAX_FAILED_ATTEMPTS,
  resetRateLimits,
  safeNextPath,
} = require("../lib/auth");

const PASSWORD = "correct-horse-battery";
const SESSION_SECRET = "test-session-secret-at-least-32-chars";
const API_TOKEN = "machine-token-abc";
const PORTFOLIO = "https://nate.example";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function enableGate({ portfolio = PORTFOLIO } = {}) {
  process.env.HOUSE_TRACKER_PASSWORD = PASSWORD;
  process.env.SESSION_SECRET = SESSION_SECRET;
  process.env.HOUSE_TRACKER_API_TOKEN = API_TOKEN;
  if (portfolio == null) delete process.env.PORTFOLIO_URL;
  else process.env.PORTFOLIO_URL = portfolio;
}

function disableGate() {
  delete process.env.HOUSE_TRACKER_PASSWORD;
  delete process.env.SESSION_SECRET;
  delete process.env.HOUSE_TRACKER_API_TOKEN;
  delete process.env.PORTFOLIO_URL;
}

async function request(port, pathname, options = {}) {
  return fetch(`http://127.0.0.1:${port}${pathname}`, {
    redirect: "manual",
    ...options,
  });
}

function loginBody({ password = PASSWORD, next } = {}) {
  const params = new URLSearchParams();
  params.set("password", password);
  if (next !== undefined) params.set("next", next);
  return params.toString();
}

async function postLogin(port, { password, next, headers } = {}) {
  return request(port, "/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(headers || {}),
    },
    body: loginBody({ password, next }),
  });
}

function setCookieHeader(res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return list.find((row) => row.startsWith(`${COOKIE_NAME}=`)) || "";
}

function cookiePair(res) {
  const raw = setCookieHeader(res);
  if (!raw) return "";
  return raw.split(";")[0];
}

describe("safeNextPath", () => {
  it("defaults empty values to / and keeps same-origin paths", () => {
    assert.equal(safeNextPath(), "/");
    assert.equal(safeNextPath(""), "/");
    assert.equal(safeNextPath("/"), "/");
    assert.equal(safeNextPath("/map"), "/map");
    assert.equal(safeNextPath("/?house=abc"), "/?house=abc");
    assert.equal(safeNextPath("/rankings?x=1"), "/rankings?x=1");
  });

  it("rejects open redirects", () => {
    assert.equal(safeNextPath("https://evil.example"), "/");
    assert.equal(safeNextPath("http://evil.example/phish"), "/");
    assert.equal(safeNextPath("//evil.example"), "/");
    assert.equal(safeNextPath("//evil.example/app"), "/");
    assert.equal(safeNextPath("/\\evil.example"), "/");
    assert.equal(safeNextPath("\\\\evil.example"), "/");
    assert.equal(safeNextPath("/map\nLocation: https://evil.example"), "/");
    assert.equal(safeNextPath("/%2f%2fevil.example"), "/");
  });
});

describe("password gate", () => {
  let server;
  let port;

  before(async () => {
    server = http.createServer(app);
    port = await listen(server);
  });

  after(() => {
    disableGate();
    server.close();
  });

  beforeEach(() => {
    resetRateLimits();
    disableGate();
  });

  it("is disabled when HOUSE_TRACKER_PASSWORD is unset", async () => {
    const page = await request(port, "/");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /House Tracker/);

    const api = await request(port, "/api/houses");
    assert.equal(api.status, 200);
    const data = await api.json();
    assert.ok(Array.isArray(data.houses));
  });

  it("keeps health endpoints open when the gate is enabled", async () => {
    enableGate();
    for (const pathname of ["/api/health", "/health"]) {
      const res = await request(port, pathname);
      assert.equal(res.status, 200, pathname);
      assert.deepEqual(await res.json(), { ok: true });
    }
  });

  it("redirects unauthenticated pages to the portfolio popup", async () => {
    enableGate();
    const res = await request(port, "/map");
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get("location"),
      `${PORTFOLIO}/?app=house-tracker&next=${encodeURIComponent("/map")}`
    );
  });

  it("returns 401 JSON for unauthenticated /api requests", async () => {
    enableGate();
    const res = await request(port, "/api/houses");
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("content-type")?.includes("json"), true);
    const data = await res.json();
    assert.equal(data.code, "UNAUTHORIZED");
    assert.equal(data.error, "Unauthorized.");
  });

  it("sets a signed HttpOnly Secure Lax cookie and 303s to next on the correct password", async () => {
    enableGate();
    const res = await postLogin(port, { next: "/rankings" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/rankings");

    const setCookie = setCookieHeader(res);
    assert.match(setCookie, new RegExp(`^${COOKIE_NAME}=`));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Max-Age=7776000/);

    const page = await request(port, "/rankings", { headers: { Cookie: cookiePair(res) } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Rankings/);
  });

  it("redirects a wrong password to the portfolio error URL and does not set a session", async () => {
    enableGate();
    const res = await postLogin(port, { password: "nope", next: "/map" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), `${PORTFOLIO}/apps/house-tracker?error=wrong-password`);
    assert.equal(setCookieHeader(res), "");
  });

  it("ignores an open-redirect next and sends the session to /", async () => {
    enableGate();
    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example"]) {
      const res = await postLogin(port, { next });
      assert.equal(res.status, 303, next);
      assert.equal(res.headers.get("location"), "/", next);
      assert.ok(setCookieHeader(res), next);
    }
  });

  it("allows machine access with the bearer token on pages and /api", async () => {
    enableGate();
    const headers = { Authorization: `Bearer ${API_TOKEN}` };

    const page = await request(port, "/", { headers });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /House Details/);

    const api = await request(port, "/api/houses", { headers });
    assert.equal(api.status, 200);
    const data = await api.json();
    assert.ok(Array.isArray(data.houses));
  });

  it("rejects a wrong bearer token", async () => {
    enableGate();
    const res = await request(port, "/api/houses", {
      headers: { Authorization: "Bearer definitely-not-it" },
    });
    assert.equal(res.status, 401);
  });

  it("rate-limits failed login attempts per IP", async () => {
    enableGate();
    const headers = { "X-Forwarded-For": "203.0.113.50" };
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
      const res = await postLogin(port, { password: "wrong", headers });
      assert.equal(res.status, 303, `attempt ${i + 1}`);
      assert.match(res.headers.get("location") || "", /wrong-password/);
    }

    const blockedWrong = await postLogin(port, { password: "wrong", headers });
    assert.equal(blockedWrong.status, 429);

    const blockedRight = await postLogin(port, { password: PASSWORD, next: "/", headers });
    assert.equal(blockedRight.status, 429);
    assert.equal(setCookieHeader(blockedRight), "");

    const otherIp = await postLogin(port, {
      password: PASSWORD,
      next: "/",
      headers: { "X-Forwarded-For": "203.0.113.51" },
    });
    assert.equal(otherIp.status, 303);
    assert.equal(otherIp.headers.get("location"), "/");
    assert.ok(setCookieHeader(otherIp));
  });

  it("serves the built-in /login page when PORTFOLIO_URL is unset", async () => {
    enableGate({ portfolio: null });

    const page = await request(port, "/login?next=/map");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /method="POST"/i);
    assert.match(html, /action="\/auth\/login"/);
    assert.match(html, /name="password"/);
    assert.match(html, /name="next"/);
    assert.match(html, /value="\/map"/);
    assert.match(html, /viewport-fit=cover/);
    assert.match(html, /class="portfolio-link"/);
    assert.match(html, /href="https:\/\/nates-portfolio\.pages\.dev"/);
    assert.match(html, /← Portfolio/);
    assert.doesNotMatch(html, /class="portfolio-link"[^>]*target="_blank"/);

    const unauth = await request(port, "/commute");
    assert.equal(unauth.status, 303);
    assert.equal(unauth.headers.get("location"), `/login?next=${encodeURIComponent("/commute")}`);

    const wrong = await postLogin(port, { password: "nope", next: "/map" });
    assert.equal(wrong.status, 303);
    assert.equal(wrong.headers.get("location"), "/login?error=wrong-password&next=%2Fmap");
  });

  it("clears the session cookie on GET /auth/logout", async () => {
    enableGate();
    const login = await postLogin(port, { next: "/" });
    const cookie = cookiePair(login);
    assert.ok(cookie);

    const logout = await request(port, "/auth/logout", { headers: { Cookie: cookie } });
    assert.equal(logout.status, 303);
    const cleared = setCookieHeader(logout);
    assert.match(cleared, new RegExp(`^${COOKIE_NAME}=`));
    assert.match(cleared, /Max-Age=0|Expires=/i);
    assert.equal(
      logout.headers.get("location"),
      `${PORTFOLIO}/?app=house-tracker&next=${encodeURIComponent("/")}`
    );
  });
});
