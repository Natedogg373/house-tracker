import { detailsUrl, escapeHtml, fetchHouses, show } from "./common.js";
import {
  TYPE_LABELS,
  answerControlHtml,
  answerHasContent,
  bindAnswerControls,
  collapseToggleHtml,
  groupQuestionsBySection,
  loadExpandedSectionKeys,
  persistExpandedSectionKeys,
  readAnswerValue,
  sectionProgress,
  sectionStorageKey,
  sectionToggleHtml,
} from "./survey-shared.js";

const SECTION_EXPANDED_STORAGE_KEY = "house-tracker:survey-fill:expanded-sections";

const root = document.querySelector("#survey-fill");
const listEl = root?.querySelector("#fill-question-list");
const emptyEl = root?.querySelector("#fill-empty");
const missingEl = root?.querySelector("#fill-missing");
const pickEl = root?.querySelector("#fill-pick");
const backLink = root?.querySelector("#back-details");
const saveBtn = root?.querySelector("#save-answers");
const saveStatus = root?.querySelector("#fill-save-status");

const AUTO_SAVE_MS = 600;

let house = null;
/** Slug requested/loaded — set synchronously so same-house re-entry can skip. */
let requestedSlug = "";
let questions = [];
let sections = [];
let answersById = new Map();
let persistTimer = 0;
let autoSaveTimer = 0;
/** Monotonic counter bumped on every local edit; used to ignore stale save responses. */
let editEpoch = 0;
let dirty = false;
let saveInFlight = false;
let saveQueued = false;
/** @type {Set<string>} */
const expandedIds = new Set();
/** Section accordion keys (sessionStorage); empty = all collapsed (fresh default). */
const expandedSectionKeys = loadExpandedSectionKeys(SECTION_EXPANDED_STORAGE_KEY);
let onHouseTitle = null;
let bound = false;
let unloadBound = false;

function persistSectionExpanded() {
  persistExpandedSectionKeys(SECTION_EXPANDED_STORAGE_KEY, expandedSectionKeys);
}

function toggleSectionExpanded(sectionId) {
  const key = sectionStorageKey(sectionId);
  if (expandedSectionKeys.has(key)) expandedSectionKeys.delete(key);
  else expandedSectionKeys.add(key);
  persistSectionExpanded();
}

function showSave(kind, text) {
  if (!saveStatus) return;
  saveStatus.hidden = false;
  saveStatus.className = `banner ${kind}`;
  saveStatus.textContent = text;
  window.clearTimeout(persistTimer);
  if (kind === "ok") {
    persistTimer = window.setTimeout(() => {
      saveStatus.hidden = true;
    }, 2400);
  }
}

function liveAnswerForQuestion(question) {
  const card = listEl.querySelector(`.survey-card[data-id="${CSS.escape(question.id)}"]`);
  if (!card) return answersById.get(question.id) || null;
  return {
    value: readAnswerValue(card, question),
    notes: card.querySelector(".answer-notes")?.value || "",
  };
}

function cardHtml(question) {
  const existing = answersById.get(question.id);
  const versionMatch = existing && Number(existing.questionVersion) === Number(question.version);
  const value = versionMatch ? existing.value : null;
  const notes = versionMatch ? existing.notes || "" : "";
  const answered = answerHasContent(versionMatch ? existing : null);
  const expanded = expandedIds.has(question.id);
  const previous =
    existing && !versionMatch
      ? `<p class="survey-previous muted">Previous answer kept (${escapeHtml(
          TYPE_LABELS[existing.questionType] || existing.questionType || "old type"
        )}): <strong>${escapeHtml(
          existing.value === null || existing.value === undefined || existing.value === ""
            ? "—"
            : String(existing.value)
        )}</strong>${
          existing.notes ? ` · notes: ${escapeHtml(existing.notes)}` : ""
        }. Enter a new answer to replace it.</p>`
      : "";
  const status = `<span class="survey-answer-status ${answered ? "is-answered" : "is-unanswered"}">${
    answered ? "Answered" : "Unanswered"
  }</span>`;
  return `<li class="survey-card survey-card-fill ${
    expanded ? "is-expanded" : "is-collapsed"
  }" data-id="${escapeHtml(question.id)}">
    ${collapseToggleHtml(question, { expanded, trailingHtml: status })}
    <div class="survey-collapse-body" ${expanded ? "" : "hidden"}>
      ${previous}
      <div class="survey-answer-control">
        ${answerControlHtml(question, value, { name: `q-${question.id}` })}
      </div>
      <label class="field">
        Notes
        <textarea class="survey-input answer-notes" rows="3" maxlength="2000" placeholder="Visit notes for this question">${escapeHtml(
          notes
        )}</textarea>
      </label>
    </div>
  </li>`;
}

function sectionBlockHtml(group) {
  if (!group.questions.length) return "";
  const progress = sectionProgress(group.questions, answersById);
  const expanded = expandedSectionKeys.has(sectionStorageKey(group.id));
  const progressHtml = `<p class="survey-section-progress" aria-label="${progress.answered} of ${progress.total} answered">
      ${progress.answered}/${progress.total} answered
    </p>`;
  return `<li class="survey-section survey-section-fill ${
    expanded ? "is-expanded" : "is-collapsed"
  }" data-section-id="${escapeHtml(group.id || "")}">
    ${sectionToggleHtml({ title: group.title, progressHtml, expanded })}
    <div class="survey-section-body" ${expanded ? "" : "hidden"}>
      <ol class="survey-question-list survey-section-questions">
        ${group.questions.map(cardHtml).join("")}
      </ol>
    </div>
  </li>`;
}

function render() {
  if (!listEl) return;

  if (!house) {
    show(pickEl, true);
    show(missingEl, false);
    show(emptyEl, false);
    listEl.hidden = true;
    if (saveBtn) saveBtn.disabled = true;
    if (backLink) backLink.href = "/";
    return;
  }

  show(pickEl, false);
  show(missingEl, false);
  if (backLink) backLink.href = detailsUrl(house.slug);
  if (typeof onHouseTitle === "function") onHouseTitle(house.address || house.slug);

  if (!questions.length) {
    show(emptyEl, true);
    listEl.hidden = true;
    if (saveBtn) saveBtn.disabled = true;
    return;
  }
  show(emptyEl, false);
  listEl.hidden = false;
  if (saveBtn) saveBtn.disabled = false;
  const groups = groupQuestionsBySection(questions, sections);
  listEl.innerHTML = groups.map(sectionBlockHtml).join("");
}

function collectAnswers() {
  return questions.map((question) => {
    const card = listEl.querySelector(`.survey-card[data-id="${CSS.escape(question.id)}"]`);
    const notes = card?.querySelector(".answer-notes")?.value || "";
    return {
      questionId: question.id,
      value: card ? readAnswerValue(card, question) : null,
      notes,
    };
  });
}

function refreshStatusBadges() {
  for (const question of questions) {
    const card = listEl.querySelector(`.survey-card[data-id="${CSS.escape(question.id)}"]`);
    if (!card) continue;
    const answered = answerHasContent(liveAnswerForQuestion(question));
    const badge = card.querySelector(".survey-answer-status");
    if (badge) {
      badge.textContent = answered ? "Answered" : "Unanswered";
      badge.classList.toggle("is-answered", answered);
      badge.classList.toggle("is-unanswered", !answered);
    }
  }
  for (const section of listEl.querySelectorAll(".survey-section-fill")) {
    const sectionId = section.dataset.sectionId || null;
    const groupQuestions = questions.filter((q) => (q.sectionId || null) === (sectionId || null));
    const liveMap = new Map(groupQuestions.map((q) => [q.id, liveAnswerForQuestion(q)]));
    const progress = sectionProgress(groupQuestions, liveMap);
    const el = section.querySelector(".survey-section-progress");
    if (el) {
      el.textContent = `${progress.answered}/${progress.total} answered`;
      el.setAttribute("aria-label", `${progress.answered} of ${progress.total} answered`);
    }
  }
}

function clearAutoSaveTimer() {
  window.clearTimeout(autoSaveTimer);
  autoSaveTimer = 0;
}

function scheduleAutoSave() {
  if (!house) return;
  dirty = true;
  editEpoch += 1;
  clearAutoSaveTimer();
  autoSaveTimer = window.setTimeout(() => {
    autoSaveTimer = 0;
    void save({ reason: "auto" });
  }, AUTO_SAVE_MS);
}

/**
 * Persist current answers. Concurrent calls coalesce: one in-flight save, then one
 * follow-up with the latest DOM answers so no keystroke is dropped.
 */
async function save({ reason = "manual", keepalive = false } = {}) {
  if (!house) return;
  if (saveInFlight) {
    saveQueued = true;
    dirty = true;
    return;
  }

  const slugAtStart = house.slug;
  const epochAtStart = editEpoch;
  const payload = { answers: collectAnswers() };
  clearAutoSaveTimer();
  dirty = false;
  saveInFlight = true;
  saveQueued = false;

  const isManual = reason === "manual";
  if (isManual) {
    if (saveBtn) saveBtn.disabled = true;
    showSave("ok", "Saving…");
    window.clearTimeout(persistTimer);
  }

  let succeeded = false;
  try {
    const res = await fetch(`/api/survey/answers/${encodeURIComponent(slugAtStart)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: Boolean(keepalive),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not save answers.");
    succeeded = true;

    // Never overwrite newer in-progress DOM edits with a stale response.
    if (editEpoch === epochAtStart && house?.slug === slugAtStart && requestedSlug === slugAtStart) {
      answersById = new Map((data.answers || []).map((a) => [a.questionId, a]));
      refreshStatusBadges();
    }

    if (isManual || reason === "auto") {
      showSave("ok", "Answers saved.");
    }
  } catch (err) {
    dirty = true;
    showSave("error", err.message || "Could not save answers.");
  } finally {
    saveInFlight = false;
    if (saveBtn && house) saveBtn.disabled = false;
    const needsFollowUp = saveQueued || dirty;
    saveQueued = false;
    if (
      succeeded &&
      needsFollowUp &&
      house?.slug === slugAtStart &&
      requestedSlug === slugAtStart
    ) {
      // Coalesce: one more save with the latest DOM answers.
      await save({ reason: isManual ? "manual" : "auto", keepalive });
    } else if (!succeeded && needsFollowUp && !autoSaveTimer && house?.slug === slugAtStart) {
      // Keep dirty; debounce a retry instead of looping on persistent failures.
      scheduleAutoSave();
    }
  }
}

/** Flush pending edits immediately (house switch / page hide). */
async function flushPending({ keepalive = false } = {}) {
  clearAutoSaveTimer();
  if (!house) return;
  if (!dirty && !saveQueued && !saveInFlight) return;
  if (saveInFlight) {
    saveQueued = true;
    // Wait for the in-flight save (+ coalesced follow-up) to finish.
    const started = Date.now();
    while (saveInFlight && Date.now() - started < 8000) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!dirty && !saveQueued) return;
  }
  await save({ reason: "flush", keepalive });
}

function bindUnloadFlush() {
  if (unloadBound) return;
  unloadBound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void flushPending({ keepalive: true });
    }
  });
  window.addEventListener("pagehide", () => {
    void flushPending({ keepalive: true });
  });
}

function bind() {
  if (bound || !listEl || !saveBtn) return;
  bound = true;
  bindAnswerControls(listEl);
  bindUnloadFlush();
  saveBtn.addEventListener("click", () => {
    clearAutoSaveTimer();
    void save({ reason: "manual" });
  });

  listEl.addEventListener("click", (event) => {
    const sectionToggle = event.target.closest(".survey-section-toggle");
    if (sectionToggle) {
      const section = sectionToggle.closest(".survey-section");
      if (!section) return;
      const draftAnswers = collectAnswers();
      for (const item of draftAnswers) {
        const prev = answersById.get(item.questionId) || {};
        answersById.set(item.questionId, {
          ...prev,
          questionId: item.questionId,
          questionVersion: questions.find((q) => q.id === item.questionId)?.version,
          value: item.value,
          notes: item.notes,
        });
      }
      toggleSectionExpanded(section.dataset.sectionId || null);
      render();
      return;
    }

    const toggle = event.target.closest(".survey-collapse-toggle");
    if (!toggle) return;
    const card = toggle.closest(".survey-card");
    if (!card) return;
    const id = card.dataset.id;
    const draftAnswers = collectAnswers();
    for (const item of draftAnswers) {
      const prev = answersById.get(item.questionId) || {};
      answersById.set(item.questionId, {
        ...prev,
        questionId: item.questionId,
        questionVersion: questions.find((q) => q.id === item.questionId)?.version,
        value: item.value,
        notes: item.notes,
      });
    }
    if (expandedIds.has(id)) expandedIds.delete(id);
    else expandedIds.add(id);
    render();
  });

  listEl.addEventListener("change", () => {
    refreshStatusBadges();
    scheduleAutoSave();
  });
  listEl.addEventListener("input", () => {
    refreshStatusBadges();
    scheduleAutoSave();
  });
}

async function loadHouse(slug) {
  const nextSlug = String(slug || "").trim();

  // Same house already loaded or loading — do not wipe form / collapse cards.
  if (nextSlug && nextSlug === requestedSlug) {
    return;
  }

  // Switching houses (or clearing): flush unsaved edits for the previous house first.
  if (requestedSlug && requestedSlug !== nextSlug) {
    await flushPending({ keepalive: false });
  }

  requestedSlug = nextSlug;
  expandedIds.clear();
  clearAutoSaveTimer();
  dirty = false;
  saveQueued = false;

  if (!nextSlug) {
    house = null;
    questions = [];
    sections = [];
    answersById = new Map();
    render();
    return;
  }

  try {
    const [housesPayload, surveyPayload] = await Promise.all([
      fetchHouses(),
      fetch(`/api/survey/answers/${encodeURIComponent(nextSlug)}`).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load survey.");
        return data;
      }),
    ]);

    // A newer loadHouse call won the race — abandon this response.
    if (requestedSlug !== nextSlug) return;

    house = (housesPayload.houses || []).find((item) => item.slug === nextSlug) || null;
    if (!house) {
      house = { slug: nextSlug, address: nextSlug };
      show(missingEl, true);
    } else {
      show(missingEl, false);
    }
    questions = surveyPayload.questions || [];
    sections = surveyPayload.sections || [];
    answersById = new Map((surveyPayload.answers || []).map((a) => [a.questionId, a]));
    // Unknown slugs still get the fill UI; missing is an informational note only.
    show(pickEl, false);
    if (!questions.length) {
      show(emptyEl, true);
      listEl.hidden = true;
      if (saveBtn) saveBtn.disabled = true;
    } else {
      show(emptyEl, false);
      listEl.hidden = false;
      if (saveBtn) saveBtn.disabled = false;
      listEl.innerHTML = groupQuestionsBySection(questions, sections).map(sectionBlockHtml).join("");
    }
    if (backLink) backLink.href = detailsUrl(house.slug);
    if (typeof onHouseTitle === "function") onHouseTitle(house.address || house.slug);
  } catch (err) {
    if (requestedSlug !== nextSlug) return;
    showSave("error", err.message || "Could not load survey.");
    house = { slug: nextSlug, address: nextSlug };
    questions = [];
    sections = [];
    answersById = new Map();
    show(pickEl, false);
    show(missingEl, true);
    show(emptyEl, true);
    listEl.hidden = true;
    if (saveBtn) saveBtn.disabled = true;
  }
}

export function initSurveyFill({ onHouseTitle: titleCb } = {}) {
  onHouseTitle = titleCb || null;
  bind();
  render();
  return {
    loadHouse,
    getSlug: () => requestedSlug || house?.slug || "",
    flushPending,
  };
}
