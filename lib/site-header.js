/**
 * Single source of truth for the sticky site header (Portfolio link + primary nav).
 * Served pages replace their <header class="site-header"> with this markup so every
 * route stays consistent without a templating engine.
 */

const PORTFOLIO_HREF = "https://nates-portfolio.pages.dev";

const NAV_ITEMS = [
  { href: "/", label: "House Details" },
  { href: "/map", label: "Map" },
  { href: "/rankings", label: "Rankings" },
  { href: "/setup", label: "Setup" },
  { href: "/commute", label: "Commute" },
  { href: "/loan-calculator", label: "Loan Calculator" },
  { href: "/manage", label: "Manage houses" },
  { href: "/about", label: "About" },
];

const HEADER_RE = /<header\s+class="site-header"[^>]*>[\s\S]*?<\/header>/i;

function normalizePathname(pathname) {
  if (!pathname || pathname === "/") return "/";
  let p = String(pathname).split("?")[0].split("#")[0];
  if (p.endsWith(".html")) p = p.slice(0, -5);
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  if (p === "/add" || p === "/graveyard") return "/manage";
  if (p === "/prerequisites" || p === "/survey" || p === "/survey/fill") return "/setup";
  if (p === "/index") return "/";
  return p || "/";
}

function siteHeaderHtml(pathname = "/") {
  const active = normalizePathname(pathname);
  const links = NAV_ITEMS.map((item) => {
    const current = item.href === active ? ' aria-current="page"' : "";
    return `        <a href="${item.href}"${current}>${item.label}</a>`;
  }).join("\n");

  return `<header class="site-header">
      <div class="header-start">
        <a class="portfolio-link" href="${PORTFOLIO_HREF}">← Portfolio</a>
        <a class="brand" href="/">
          <img src="/favicon.svg" alt="" />
          <span>House Tracker</span>
        </a>
      </div>
      <button type="button" class="nav-toggle" aria-controls="site-nav" aria-expanded="false" aria-label="Open menu">
        <span class="nav-toggle-bars" aria-hidden="true"></span>
      </button>
      <nav id="site-nav" class="nav" aria-label="Primary">
${links}
      </nav>
    </header>`;
}

function replaceSiteHeader(html, pathname) {
  if (!HEADER_RE.test(html)) return html;
  return html.replace(HEADER_RE, siteHeaderHtml(pathname));
}

module.exports = {
  PORTFOLIO_HREF,
  NAV_ITEMS,
  HEADER_RE,
  normalizePathname,
  siteHeaderHtml,
  replaceSiteHeader,
};
