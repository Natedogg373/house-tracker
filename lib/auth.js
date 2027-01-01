const crypto = require("crypto");
const { PORTFOLIO_HREF } = require("./site-header");

const COOKIE_NAME = "ht_session";
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
};

const failedAttempts = new Map();
let ephemeralSessionSecret = "";
let warnedEphemeralSecret = false;
let warnedDisabledGate = false;

function trimEnv(name) {
  return String(process.env[name] || "").trim();
}

function isGateEnabled() {
  return Boolean(trimEnv("HOUSE_TRACKER_PASSWORD"));
}

function portfolioOrigin() {
  return trimEnv("PORTFOLIO_URL").replace(/\/+$/, "");
}

function sessionSecret() {
  const fromEnv = trimEnv("SESSION_SECRET");
  if (fromEnv) return fromEnv;
  if (!ephemeralSessionSecret) {
    ephemeralSessionSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralSessionSecret;
}

function timingSafeEqualString(a, b) {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function passwordMatches(submitted) {
  return timingSafeEqualString(submitted, trimEnv("HOUSE_TRACKER_PASSWORD"));
}

function bearerMatches(req) {
  const header = String(req.headers.authorization || "");
  const prefix = "Bearer ";
  if (!header.startsWith(prefix)) return false;
  const token = header.slice(prefix.length);
  if (!token) return false;
  const dedicated = trimEnv("HOUSE_TRACKER_API_TOKEN");
  const dataToken = trimEnv("HOUSE_DATA_API_TOKEN");
  return (
    (Boolean(dedicated) && timingSafeEqualString(token, dedicated)) ||
    (Boolean(dataToken) && timingSafeEqualString(token, dataToken))
  );
}

/**
 * Same-origin path only. Rejects protocol-relative URLs, backslashes, and
 * anything that is not a root-relative path. Unsafe values become `/`.
 */
function safeNextPath(raw) {
  if (raw == null || raw === "") return "/";
  const value = String(raw);
  if (!value.startsWith("/")) return "/";
  if (value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (value.includes("\\") || /[\r\n]/.test(value)) return "/";
  if (value.includes("://")) return "/";
  try {
    const decoded = decodeURIComponent(value);
    if (decoded.includes("//") || decoded.includes("\\")) return "/";
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) return "/";
  } catch {
    return "/";
  }
  return value;
}

function requestPath(req) {
  return safeNextPath(req.originalUrl || req.url || "/");
}

function hmac(payload) {
  return crypto.createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
}

function signSession() {
  const payload = Buffer.from(JSON.stringify({ v: 1, exp: Date.now() + MAX_AGE_MS })).toString("base64url");
  return `${payload}.${hmac(payload)}`;
}

function sessionIsValid(value) {
  if (!value || typeof value !== "string") return false;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!payload || !sig) return false;
  const expected = hmac(payload);
  if (!timingSafeEqualString(sig, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data || data.v !== 1 || typeof data.exp !== "number") return false;
    return data.exp > Date.now();
  } catch {
    return false;
  }
}

function parseCookieHeader(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    let val = part.slice(idx + 1).trim();
    if (val.startsWith("\"") && val.endsWith("\"")) val = val.slice(1, -1);
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function resetRateLimits() {
  failedAttempts.clear();
}

function pruneRateLimit(ip) {
  const rec = failedAttempts.get(ip);
  if (!rec) return null;
  if (Date.now() > rec.resetAt) {
    failedAttempts.delete(ip);
    return null;
  }
  return rec;
}

function isRateLimited(ip) {
  const rec = pruneRateLimit(ip);
  return Boolean(rec && rec.count >= MAX_FAILED_ATTEMPTS);
}

function recordFailure(ip) {
  const rec = pruneRateLimit(ip);
  if (!rec) {
    failedAttempts.set(ip, { count: 1, resetAt: Date.now() + RATE_LIMIT_WINDOW_MS });
    return;
  }
  rec.count += 1;
}

function clearFailures(ip) {
  failedAttempts.delete(ip);
}

function setSessionCookie(res) {
  res.cookie(COOKIE_NAME, signSession(), { ...COOKIE_OPTIONS, maxAge: MAX_AGE_MS });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, COOKIE_OPTIONS);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function loginPageHtml({ nextPath, error }) {
  const next = safeNextPath(nextPath);
  const err =
    error === "wrong-password"
      ? "Wrong password."
      : error === "rate-limited"
        ? "Too many attempts. Try again later."
        : "";
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>House Tracker login</title>
    <style>
      :root { color-scheme: light; }
      *, *::before, *::after { box-sizing: border-box; }
      html { max-width: 100%; overflow-x: clip; }
      body { margin: 0; min-height: 100%; min-height: 100dvh; max-width: 100%; font-family: system-ui, sans-serif; background: #f3efe7; color: #1f1b16; padding-bottom: env(safe-area-inset-bottom); }
      .site-header { display: flex; align-items: center; gap: .65rem; padding: max(.7rem, env(safe-area-inset-top)) max(.75rem, env(safe-area-inset-right)) .7rem max(.75rem, env(safe-area-inset-left)); background: #2c4a3e; color: #f6f3ee; position: sticky; top: 0; z-index: 2000; max-width: 100%; min-width: 0; }
      .portfolio-link { flex-shrink: 0; color: inherit; text-decoration: none; font-size: .92rem; font-weight: 500; white-space: nowrap; min-height: 44px; display: inline-flex; align-items: center; padding: .35rem .15rem; }
      .portfolio-link:hover { text-decoration: underline; }
      .brand { color: inherit; text-decoration: none; font-weight: 650; font-size: 1.05rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .login-main { min-height: calc(100dvh - 3.75rem); display: grid; place-items: center; padding: 1rem max(.75rem, env(safe-area-inset-right)) calc(2rem + env(safe-area-inset-bottom)) max(.75rem, env(safe-area-inset-left)); width: 100%; max-width: 100%; box-sizing: border-box; }
      form { width: min(22rem, 100%); max-width: 100%; background: #fffcf7; border: 1px solid #ddd4c6; border-radius: 18px; padding: 1.5rem; box-shadow: 0 16px 40px rgba(31,27,22,.06); display: grid; gap: .85rem; box-sizing: border-box; }
      h1 { font-size: 1.25rem; margin: 0; overflow-wrap: anywhere; }
      label { display: grid; gap: .35rem; font-size: .85rem; font-weight: 600; min-width: 0; }
      input { font: inherit; padding: .65rem .7rem; border: 1px solid #ddd4c6; border-radius: 10px; width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; }
      button { font: inherit; font-weight: 600; padding: .7rem 1rem; border: 0; border-radius: 999px; background: #2c4a3e; color: #f6f3ee; cursor: pointer; min-height: 44px; width: 100%; }
      .err { color: #9a3412; font-size: .9rem; margin: 0; overflow-wrap: anywhere; }
    </style>
  </head>
  <body>
    <header class="site-header">
      <a class="portfolio-link" href="${PORTFOLIO_HREF}">← Portfolio</a>
      <a class="brand" href="./">House Tracker</a>
    </header>
    <main class="login-main">
      <form method="POST" action="/auth/login">
        <h1>House Tracker</h1>
        ${err ? `<p class="err">${escapeHtml(err)}</p>` : ""}
        <label>Password
          <input type="password" name="password" autocomplete="current-password" required autofocus />
        </label>
        <input type="hidden" name="next" value="${escapeHtml(next)}" />
        <button type="submit">Submit</button>
      </form>
    </main>
  </body>
</html>`;
}

function unauthenticatedLocation(nextPath) {
  const next = safeNextPath(nextPath);
  const portfolio = portfolioOrigin();
  if (portfolio) {
    return `${portfolio}/?app=house-tracker&next=${encodeURIComponent(next)}`;
  }
  const qs = new URLSearchParams({ next });
  return `/login?${qs}`;
}

function wrongPasswordLocation(nextPath) {
  const portfolio = portfolioOrigin();
  if (portfolio) {
    return `${portfolio}/apps/house-tracker?error=wrong-password`;
  }
  const qs = new URLSearchParams({ error: "wrong-password", next: safeNextPath(nextPath) });
  return `/login?${qs}`;
}

function rejectUnauthenticated(req, res) {
  if (req.path.startsWith("/api/")) {
    return res.status(401).json({ error: "Unauthorized.", code: "UNAUTHORIZED" });
  }
  return res.redirect(303, unauthenticatedLocation(requestPath(req)));
}

function loginHandler(req, res) {
  const nextPath = safeNextPath(req.body?.next);
  if (!isGateEnabled()) {
    return res.redirect(303, nextPath);
  }

  const ip = clientIp(req);
  if (isRateLimited(ip)) {
    return res.status(429).type("text").send("Too many login attempts. Try again later.");
  }

  const submitted = req.body?.password;
  if (typeof submitted !== "string" || !passwordMatches(submitted)) {
    recordFailure(ip);
    return res.redirect(303, wrongPasswordLocation(nextPath));
  }

  clearFailures(ip);
  setSessionCookie(res);
  return res.redirect(303, nextPath);
}

function logoutHandler(req, res) {
  clearSessionCookie(res);
  if (!isGateEnabled()) {
    return res.redirect(303, "/");
  }
  return res.redirect(303, unauthenticatedLocation("/"));
}

function loginPageHandler(req, res) {
  if (!isGateEnabled()) {
    return res.redirect(303, "/");
  }
  const portfolio = portfolioOrigin();
  if (portfolio) {
    return res.redirect(303, unauthenticatedLocation(req.query?.next));
  }
  const error = typeof req.query.error === "string" ? req.query.error : "";
  res
    .status(200)
    .type("html")
    .send(loginPageHtml({ nextPath: req.query?.next, error }));
}

function isAuthenticated(req) {
  if (bearerMatches(req)) return true;
  const cookies = parseCookieHeader(req.headers.cookie);
  return sessionIsValid(cookies[COOKIE_NAME]);
}

function gateMiddleware(req, res, next) {
  if (!isGateEnabled()) return next();
  const path = req.path;
  if (path === "/api/health" || path === "/health") return next();
  if (path === "/auth/login" && req.method === "POST") return next();
  if (path === "/auth/logout") return next();
  if (path === "/login" && (req.method === "GET" || req.method === "HEAD")) return next();
  if (isAuthenticated(req)) return next();
  return rejectUnauthenticated(req, res);
}

function mountAuth(app) {
  app.post("/auth/login", loginHandler);
  app.get("/auth/logout", logoutHandler);
  app.get("/login", loginPageHandler);
  app.use(gateMiddleware);
}

function logAuthStartup() {
  if (!isGateEnabled()) {
    if (!warnedDisabledGate) {
      console.warn(
        "[auth] HOUSE_TRACKER_PASSWORD is unset; password gate is DISABLED. The app is reachable without a login."
      );
      warnedDisabledGate = true;
    }
    return;
  }
  console.log("[auth] Password gate enabled.");
  if (!trimEnv("SESSION_SECRET") && !warnedEphemeralSecret) {
    console.warn(
      "[auth] SESSION_SECRET is unset; signing cookies with an ephemeral key (sessions reset on restart)."
    );
    warnedEphemeralSecret = true;
  }
  if (!portfolioOrigin()) {
    console.warn("[auth] PORTFOLIO_URL is unset; serving the built-in /login page.");
  }
  if (!trimEnv("HOUSE_TRACKER_API_TOKEN") && !trimEnv("HOUSE_DATA_API_TOKEN")) {
    console.warn("[auth] HOUSE_TRACKER_API_TOKEN is unset; machine bearer access is disabled.");
  }
}

module.exports = {
  COOKIE_NAME,
  MAX_AGE_MS,
  MAX_FAILED_ATTEMPTS,
  RATE_LIMIT_WINDOW_MS,
  COOKIE_OPTIONS,
  safeNextPath,
  isGateEnabled,
  resetRateLimits,
  mountAuth,
  logAuthStartup,
  sessionIsValid,
  signSession,
};
