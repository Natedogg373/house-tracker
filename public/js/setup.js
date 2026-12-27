import { initSurveyEdit } from "./survey-edit.js";
import "./prerequisites-page.js";

const tabs = document.querySelectorAll(".page-tab");
const panels = document.querySelectorAll("[data-tab-panel]");
const ledeEl = document.querySelector("#setup-lede");

let editReady = false;

function tabFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const raw = String(params.get("tab") || "").trim().toLowerCase();
  if (raw === "prerequisites" || raw === "prereq") return "prerequisites";
  return "survey";
}

function setTab(tab, { syncUrl = true } = {}) {
  const next = tab === "prerequisites" ? "prerequisites" : "survey";
  for (const btn of tabs) {
    const active = btn.dataset.tab === next;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }
  for (const panel of panels) {
    const show = panel.dataset.tabPanel === next;
    panel.hidden = !show;
  }
  if (ledeEl) {
    ledeEl.textContent =
      next === "prerequisites"
        ? "Set hard filters that color House Details metrics green (pass) or red (fail)."
        : "Edit sections and questions for the shared visit checklist.";
  }
  document.title =
    next === "prerequisites" ? "Prerequisites · House Tracker" : "Survey builder · House Tracker";

  if (next === "survey" && !editReady) {
    initSurveyEdit();
    editReady = true;
  }

  if (syncUrl) {
    const url = new URL(window.location.href);
    url.pathname = "/setup";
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
