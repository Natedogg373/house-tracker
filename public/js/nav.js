const NAV_MQ = window.matchMedia("(max-width: 839px)");

const NAV_PATH_ALIASES = {
  "/index.html": "/",
  "/add": "/manage",
  "/add.html": "/manage",
  "/graveyard": "/manage",
  "/graveyard.html": "/manage",
  "/prerequisites": "/setup",
  "/prerequisites.html": "/setup",
  "/survey": "/setup",
  "/survey.html": "/setup",
  "/survey/fill": "/setup",
  "/survey-fill.html": "/setup",
};

function currentNavPath() {
  let pathname = window.location.pathname || "/";
  if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.slice(0, -1);
  if (NAV_PATH_ALIASES[pathname]) return NAV_PATH_ALIASES[pathname];
  if (pathname.endsWith(".html")) {
    const pretty = pathname.slice(0, -5);
    return pretty === "/index" ? "/" : pretty || "/";
  }
  return pathname || "/";
}

function markActiveNav() {
  const nav = document.querySelector("#site-nav");
  if (!nav) return;
  const activePath = currentNavPath();
  for (const link of nav.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href");
    if (!href || href.startsWith("#") || href.startsWith("http")) continue;
    const linkPath = href.split("?")[0].split("#")[0] || "/";
    const isCurrent = linkPath === activePath;
    if (isCurrent) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function setNavOpen(open) {
  const header = document.querySelector(".site-header");
  const toggle = document.querySelector(".nav-toggle");
  const nav = document.querySelector("#site-nav");
  if (!header || !toggle || !nav) return;
  const isOpen = Boolean(open) && NAV_MQ.matches;
  header.classList.toggle("is-open", isOpen);
  document.body.classList.toggle("nav-open", isOpen);
  toggle.setAttribute("aria-expanded", isOpen ? "true" : "false");
  toggle.setAttribute("aria-label", isOpen ? "Close menu" : "Open menu");
}

function initNav() {
  const header = document.querySelector(".site-header");
  const toggle = document.querySelector(".nav-toggle");
  const nav = document.querySelector("#site-nav");
  markActiveNav();
  if (!header || !toggle || !nav) return;

  toggle.addEventListener("click", (event) => {
    event.stopPropagation();
    setNavOpen(toggle.getAttribute("aria-expanded") !== "true");
  });

  nav.addEventListener("click", (event) => {
    if (event.target.closest("a")) setNavOpen(false);
  });

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".site-header")) setNavOpen(false);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setNavOpen(false);
  });

  const sync = () => setNavOpen(false);
  if (NAV_MQ.addEventListener) NAV_MQ.addEventListener("change", sync);
  else NAV_MQ.addListener(sync);

  setNavOpen(false);
}

initNav();
