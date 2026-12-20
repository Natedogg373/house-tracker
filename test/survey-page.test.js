const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");

describe("survey page URL helpers", () => {
  it("builds fill/edit URLs pointing at House Details and Setup", async () => {
    globalThis.CSS = globalThis.CSS || { escape: (value) => String(value) };
    const shared = await import(pathToFileURL(path.join(root, "public/js/survey-shared.js")).href);

    assert.equal(shared.surveyFillUrl("abc"), "/?house=abc#survey-section");
    assert.equal(shared.surveyFillUrl(""), "/#survey-section");
    assert.equal(shared.surveyEditUrl(), "/setup?tab=survey");
    assert.equal(shared.surveyEditUrl("abc"), "/setup?tab=survey");
    assert.equal(shared.surveyPageUrl({ mode: "fill", house: "x" }), "/?house=x#survey-section");
    assert.equal(shared.surveyPageUrl({ mode: "edit" }), "/setup?tab=survey");

    assert.deepEqual(shared.parseSurveyUrl("/survey"), { mode: "fill", house: "" });
    assert.deepEqual(shared.parseSurveyUrl("/survey?house=demo"), { mode: "fill", house: "demo" });
    assert.deepEqual(shared.parseSurveyUrl("/survey?mode=edit"), { mode: "edit", house: "" });
    assert.deepEqual(shared.parseSurveyUrl("/survey?mode=setup&house=a"), {
      mode: "edit",
      house: "a",
    });
    assert.deepEqual(shared.parseSurveyUrl("/survey?mode=fill&house=a"), {
      mode: "fill",
      house: "a",
    });
  });

  it("wires Setup HTML to the survey builder and prerequisites panels", () => {
    const html = fs.readFileSync(path.join(root, "public/setup.html"), "utf8");
    assert.match(html, /id="setup-page"/);
    assert.match(html, /data-tab="survey"/);
    assert.match(html, /data-tab="prerequisites"/);
    assert.match(html, /id="survey-edit"/);
    assert.match(html, /id="prereq-list"/);
    assert.match(html, /setup\.js/);
  });

  it("wires House Details to the survey fill panel", () => {
    const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
    assert.match(html, /id="survey-fill"/);
    assert.match(html, /id="save-answers"/);
    assert.match(html, /id="fill-question-list"/);
    assert.match(html, /id="fill-save-status"/);
    assert.match(html, /dashboard\.js/);
  });

  it("House Details survey wiring skips same-slug reloads and enables auto-save flush", () => {
    const dashboard = fs.readFileSync(path.join(root, "public/js/dashboard.js"), "utf8");
    const fill = fs.readFileSync(path.join(root, "public/js/survey-fill.js"), "utf8");

    assert.match(dashboard, /function renderSurveySection/);
    assert.match(dashboard, /getSlug\(\)\s*===\s*house\.slug/);
    assert.match(fill, /scheduleAutoSave/);
    assert.match(fill, /flushPending/);
    assert.match(fill, /keepalive:\s*Boolean\(keepalive\)|keepalive:\s*true/);
  });
});
