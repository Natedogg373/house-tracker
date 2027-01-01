const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const path = require("path");
const os = require("os");

process.env.GIT_PULL_ENABLED = "false";
process.env.USE_SAMPLE_DATA = "true";
process.env.GEOCODE_PREFETCH = "false";
process.env.GEOCODE_CACHE_PATH = path.join(os.tmpdir(), `geocode-header-${process.pid}.json`);
process.env.RANKINGS_PATH = path.join(os.tmpdir(), `rankings-header-${process.pid}.json`);
process.env.INTEREST_PATH = path.join(os.tmpdir(), `interest-header-${process.pid}.json`);
process.env.GEOFENCES_PATH = path.join(os.tmpdir(), `geofences-header-${process.pid}.json`);
process.env.SURVEY_DB_PATH = path.join(os.tmpdir(), `survey-header-${process.pid}.db`);
delete process.env.HOUSE_TRACKER_PASSWORD;
delete process.env.PORTFOLIO_URL;

const {
  PORTFOLIO_HREF,
  NAV_ITEMS,
  siteHeaderHtml,
  normalizePathname,
  replaceSiteHeader,
} = require("../lib/site-header");
const { app } = require("../server");

const PAGES = [
  { path: "/", label: "House Details" },
  { path: "/map", label: "Map" },
  { path: "/rankings", label: "Rankings" },
  { path: "/setup", label: "Setup" },
  { path: "/commute", label: "Commute" },
  { path: "/loan-calculator", label: "Loan Calculator" },
  { path: "/manage", label: "Manage houses" },
  { path: "/about", label: "About" },
];

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

describe("site header helper", () => {
  it("normalizes legacy paths to their current sections", () => {
    assert.equal(normalizePathname("/add"), "/manage");
    assert.equal(normalizePathname("/graveyard.html"), "/manage");
    assert.equal(normalizePathname("/prerequisites"), "/setup");
    assert.equal(normalizePathname("/survey?house=x"), "/setup");
    assert.equal(normalizePathname("/index.html"), "/");
  });

  it("renders Portfolio link and active aria-current for the current page", () => {
    const html = siteHeaderHtml("/loan-calculator");
    assert.match(html, new RegExp(`class="portfolio-link"[^>]*href="${PORTFOLIO_HREF.replace(/\./g, "\\.")}"`));
    assert.match(html, /← Portfolio/);
    assert.doesNotMatch(html, /portfolio-link[^>]*target=/);
    assert.match(html, /aria-current="page">Loan Calculator/);
    assert.doesNotMatch(html, /aria-current="page">Map/);
    for (const item of NAV_ITEMS) {
      assert.match(html, new RegExp(`href="${item.href}"`));
    }
  });

  it("replaces an existing site-header block", () => {
    const before = `<body><header class="site-header"><a href="/">old</a></header><main></main></body>`;
    const after = replaceSiteHeader(before, "/map");
    assert.match(after, /aria-current="page">Map/);
    assert.match(after, /portfolio-link/);
    assert.doesNotMatch(after, />old</);
  });
});

describe("site header on pages", () => {
  let server;
  let port;

  before(async () => {
    server = http.createServer(app);
    port = await listen(server);
  });

  after(() => server.close());

  for (const page of PAGES) {
    it(`includes Portfolio + active nav on ${page.path}`, async () => {
      const res = await fetch(`http://127.0.0.1:${port}${page.path}`);
      const html = await res.text();
      assert.equal(res.status, 200);
      assert.match(html, /class="portfolio-link"/);
      assert.match(html, new RegExp(`href="${PORTFOLIO_HREF.replace(/\./g, "\\.")}"`));
      assert.match(html, /← Portfolio/);
      assert.doesNotMatch(html, /class="portfolio-link"[^>]*target="_blank"/);
      assert.match(html, new RegExp(`aria-current="page">${page.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.match(html, /class="brand"[^>]*href="\/"/);
      assert.match(html, /id="site-nav"/);
      assert.match(html, /class="nav-toggle"/);
    });
  }
});
