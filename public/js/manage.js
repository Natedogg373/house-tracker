const tabs = document.querySelectorAll(".page-tab");
const panels = document.querySelectorAll("[data-tab-panel]");

function tabFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const raw = String(params.get("tab") || "").trim().toLowerCase();
  if (raw === "graveyard" || raw === "sold") return "graveyard";
  return "add";
}

function setTab(tab, { syncUrl = true } = {}) {
  const next = tab === "graveyard" ? "graveyard" : "add";
  for (const btn of tabs) {
    const active = btn.dataset.tab === next;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }
  for (const panel of panels) {
    panel.hidden = panel.dataset.tabPanel !== next;
  }
  document.title =
    next === "graveyard" ? "Graveyard · House Tracker" : "Add a house · House Tracker";

  if (syncUrl) {
    const url = new URL(window.location.href);
    url.pathname = "/manage";
    url.searchParams.set("tab", next);
    history.replaceState({ tab: next }, "", `${url.pathname}?${url.searchParams.toString()}`);
  }
}

for (const btn of tabs) {
  btn.addEventListener("click", () => setTab(btn.dataset.tab));
}

window.addEventListener("popstate", () => {
  setTab(tabFromLocation(), { syncUrl: false });
});

setTab(tabFromLocation(), { syncUrl: true });
