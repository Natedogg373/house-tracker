import { escapeHtml, fetchHouses, isActiveHouse, show, sortHousesByStreetNumber } from "./common.js";

const PAGE_SIZE = 25;

const SERIES_COLORS = [
  { stroke: "#2c4a3e", fill: "rgba(44, 74, 62, 0.2)" },
  { stroke: "#9a3412", fill: "rgba(154, 52, 18, 0.18)" },
  { stroke: "#1d4ed8", fill: "rgba(29, 78, 216, 0.16)" },
  { stroke: "#9a6700", fill: "rgba(154, 103, 0, 0.18)" },
  { stroke: "#5c4d3d", fill: "rgba(92, 77, 61, 0.18)" },
  { stroke: "#166534", fill: "rgba(22, 101, 52, 0.18)" },
];

const els = {
  providerNotice: document.querySelector("#commute-provider-notice"),
  demoBanner: document.querySelector("#commute-demo-banner"),
  locationsList: document.querySelector("#locations-list"),
  locationAdd: document.querySelector("#location-add"),
  locationsSave: document.querySelector("#locations-save"),
  locationsStatus: document.querySelector("#locations-status"),
  timezone: document.querySelector("#setting-timezone"),
  interval: document.querySelector("#setting-interval"),
  weekends: document.querySelector("#setting-weekends"),
  windowsEditor: document.querySelector("#windows-editor"),
  settingsSave: document.querySelector("#settings-save"),
  sampleNow: document.querySelector("#sample-now"),
  settingsStatus: document.querySelector("#settings-status"),
  filterHouse: document.querySelector("#filter-house"),
  filterLocation: document.querySelector("#filter-location"),
  slotChart: document.querySelector("#slot-chart"),
  slotHistogram: document.querySelector("#slot-histogram"),
  statsBody: document.querySelector("#stats-body"),
  compareBody: document.querySelector("#compare-body"),
  samplesBody: document.querySelector("#samples-body"),
  samplesCsv: document.querySelector("#samples-csv"),
  samplesPrev: document.querySelector("#samples-prev"),
  samplesNext: document.querySelector("#samples-next"),
  samplesPageLabel: document.querySelector("#samples-page-label"),
};

const state = {
  provider: { provider: "tomtom", configured: false, message: null },
  settings: null,
  locations: [],
  houses: [],
  stats: null,
  samples: [],
  samplesTotal: 0,
  samplesOffset: 0,
  compareSort: { key: "house", dir: 1 },
  draftLocations: [],
  /** null = All locations; otherwise a Set of selected location ids */
  selectedLocationIds: null,
};

function fmtMinutes(value) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return Number(value).toFixed(1);
}

function directionLabel(dir) {
  return dir === "to_home" ? "Work → house" : "House → work";
}

async function api(pathname, options = {}) {
  const res = await fetch(pathname, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function setStatus(el, message, kind = "") {
  if (!el) return;
  el.textContent = message || "";
  el.classList.toggle("is-error", kind === "error");
  el.classList.toggle("is-ok", kind === "ok");
}

function renderProviderNotice() {
  const configured = Boolean(state.provider?.configured);
  show(els.providerNotice, !configured);
  if (!configured) {
    els.providerNotice.textContent =
      state.provider?.message ||
      "Add an API key in Coolify (TOMTOM_API_KEY, or COMMUTE_PROVIDER=google with GOOGLE_MAPS_API_KEY), then redeploy.";
  }
}

function emptyLocationDraft() {
  return { id: null, label: "", address: "", active: true, _key: `new-${Date.now()}-${Math.random()}` };
}

function renderLocations() {
  const list = state.draftLocations;
  if (!list.length) {
    els.locationsList.innerHTML = `<li class="muted commute-empty">No work locations yet. Add one below.</li>`;
    return;
  }
  els.locationsList.innerHTML = list
    .map((loc, index) => {
      const key = loc.id || loc._key || index;
      return `
        <li class="commute-location-row" data-index="${index}">
          <label class="field">
            Label
            <input type="text" data-field="label" value="${escapeHtml(loc.label || "")}" placeholder="Office" />
          </label>
          <label class="field commute-location-address">
            Address
            <input type="text" data-field="address" value="${escapeHtml(loc.address || "")}" placeholder="Street, city, state" />
          </label>
          <label class="field commute-toggle-field" title="Active">
            <input type="checkbox" data-field="active" ${loc.active !== false ? "checked" : ""} />
            Active
          </label>
          <button type="button" class="icon-btn danger-text commute-location-remove" data-index="${index}" aria-label="Remove location">Remove</button>
          <p class="muted commute-location-meta">${
            loc.lat != null && loc.lng != null
              ? `Geocoded · ${Number(loc.lat).toFixed(4)}, ${Number(loc.lng).toFixed(4)}`
              : loc.id
                ? "Needs geocode on save"
                : "New"
          }</p>
        </li>`;
    })
    .join("");
}

function readLocationDraftsFromDom() {
  const rows = [...els.locationsList.querySelectorAll(".commute-location-row")];
  state.draftLocations = rows.map((row, index) => {
    const prev = state.draftLocations[index] || {};
    return {
      ...prev,
      label: row.querySelector('[data-field="label"]')?.value || "",
      address: row.querySelector('[data-field="address"]')?.value || "",
      active: Boolean(row.querySelector('[data-field="active"]')?.checked),
    };
  });
}

function renderWindows() {
  const windows = state.settings?.windows || [];
  els.windowsEditor.innerHTML = windows
    .map((win, index) => {
      return `
        <div class="commute-window-row" data-index="${index}">
          <h3 class="commute-window-title">${escapeHtml(win.label || win.id || `Window ${index + 1}`)}</h3>
          <label class="field">
            Start
            <span class="commute-time-wrap">
              <input type="time" data-field="start" value="${escapeHtml(win.start || "")}" />
            </span>
          </label>
          <label class="field">
            End
            <span class="commute-time-wrap">
              <input type="time" data-field="end" value="${escapeHtml(win.end || "")}" />
            </span>
          </label>
          <label class="field">
            Direction
            <select data-field="direction">
              <option value="to_work" ${win.direction === "to_work" ? "selected" : ""}>House → work</option>
              <option value="to_home" ${win.direction === "to_home" ? "selected" : ""}>Work → house</option>
            </select>
          </label>
        </div>`;
    })
    .join("");
}

function readSettingsFromDom() {
  const windows = [...els.windowsEditor.querySelectorAll(".commute-window-row")].map((row, index) => {
    const prev = state.settings.windows[index] || {};
    return {
      ...prev,
      start: row.querySelector('[data-field="start"]')?.value || prev.start,
      end: row.querySelector('[data-field="end"]')?.value || prev.end,
      direction: row.querySelector('[data-field="direction"]')?.value || prev.direction,
    };
  });
  return {
    timezone: els.timezone.value.trim() || "America/Chicago",
    intervalMinutes: Number(els.interval.value) || 30,
    includeWeekends: Boolean(els.weekends.checked),
    windows,
  };
}

function fillSettingsForm() {
  const s = state.settings;
  els.timezone.value = s.timezone || "America/Chicago";
  els.interval.value = String(s.intervalMinutes ?? 30);
  els.weekends.checked = Boolean(s.includeWeekends);
  renderWindows();
}

function isAllLocationsSelected() {
  return state.selectedLocationIds == null;
}

function selectedLocationIdList() {
  if (state.selectedLocationIds == null) return [];
  return [...state.selectedLocationIds];
}

function pruneSelectedLocations() {
  if (state.selectedLocationIds == null) return;
  const valid = new Set(state.locations.map((l) => l.id));
  const next = [...state.selectedLocationIds].filter((id) => valid.has(id));
  if (!next.length || next.length === state.locations.length) {
    state.selectedLocationIds = null;
  } else {
    state.selectedLocationIds = new Set(next);
  }
}

function fillFilters() {
  const houseValue = els.filterHouse.value;
  const activeHouses = sortHousesByStreetNumber(
    state.houses.filter((h) => isActiveHouse(h, state.interest))
  );
  els.filterHouse.innerHTML =
    `<option value="">All houses</option>` +
    activeHouses
      .map((h) => `<option value="${escapeHtml(h.slug)}">${escapeHtml(h.address || h.slug)}</option>`)
      .join("");
  if ([...els.filterHouse.options].some((o) => o.value === houseValue)) els.filterHouse.value = houseValue;

  pruneSelectedLocations();
  const allSelected = isAllLocationsSelected();
  const selected = state.selectedLocationIds;
  const chips = [
    `<label class="choice-chip">
      <input type="checkbox" data-location-all value="all" ${allSelected ? "checked" : ""} />
      <span>All</span>
    </label>`,
  ];
  for (const loc of state.locations) {
    const checked = allSelected || (selected && selected.has(loc.id));
    chips.push(`
      <label class="choice-chip">
        <input type="checkbox" data-location-id="${escapeHtml(loc.id)}" ${checked ? "checked" : ""} />
        <span>${escapeHtml(loc.label || loc.address || loc.id)}</span>
      </label>`);
  }
  els.filterLocation.innerHTML = chips.join("");
}

function filterQuery() {
  const params = new URLSearchParams();
  if (els.filterHouse.value) params.set("house", els.filterHouse.value);
  const ids = selectedLocationIdList();
  if (ids.length) params.set("location", ids.join(","));
  return params;
}

function seriesColor(index) {
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

function renderSlotChart(distribution, { groupByLocation = false } = {}) {
  const rows = (distribution || []).filter((d) => d.count > 0);
  if (!rows.length) {
    els.slotChart.innerHTML = `<p class="muted">No samples yet for this filter.</p>`;
    els.slotHistogram.innerHTML = "";
    return;
  }

  const slots = [...new Set(rows.map((r) => r.slot))];
  const locations = groupByLocation
    ? [...new Set(rows.map((r) => r.locationId).filter(Boolean))]
    : [null];
  const locationLabels = new Map();
  for (const row of rows) {
    if (row.locationId) locationLabels.set(row.locationId, row.locationLabel || row.locationId);
  }

  const width = 720;
  const height = 260;
  const pad = { top: 20, right: 16, bottom: 40, left: 40 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const maxY = Math.max(5, ...rows.map((r) => r.max || 0)) * 1.1;
  const slotW = innerW / Math.max(1, slots.length);
  const seriesCount = Math.max(1, locations.length);
  const clusterHalf = Math.min(22, slotW * 0.36);
  const bandHalf = seriesCount > 1 ? clusterHalf / seriesCount : Math.min(18, slotW * 0.28);

  const yScale = (mins) => pad.top + innerH - (mins / maxY) * innerH;
  const xCenter = (slotIndex, seriesIndex) => {
    const base = pad.left + slotW * slotIndex + slotW / 2;
    if (seriesCount <= 1) return base;
    const offset = (seriesIndex - (seriesCount - 1) / 2) * (bandHalf * 2 + 2);
    return base + offset;
  };

  const bands = slots
    .map((slot, slotIndex) => {
      return locations
        .map((locationId, seriesIndex) => {
          const row = rows.find(
            (r) => r.slot === slot && (locationId == null || r.locationId === locationId)
          );
          if (!row) return "";
          const x = xCenter(slotIndex, seriesIndex);
          const yMin = yScale(row.max);
          const yMax = yScale(row.min);
          const yMed = yScale(row.median);
          const color = seriesColor(seriesIndex);
          return `
            <g class="commute-band" data-location="${escapeHtml(locationId || "")}">
              <line x1="${x}" x2="${x}" y1="${yMin}" y2="${yMax}" class="commute-whisker" style="stroke:${color.stroke}" />
              <rect x="${x - bandHalf}" y="${yMin}" width="${bandHalf * 2}" height="${Math.max(2, yMax - yMin)}" class="commute-band-fill" rx="4" style="fill:${color.fill}" />
              <line x1="${x - bandHalf}" x2="${x + bandHalf}" y1="${yMed}" y2="${yMed}" class="commute-median" style="stroke:${color.stroke}" />
            </g>`;
        })
        .join("");
    })
    .join("");

  const slotLabels = slots
    .map((slot, i) => {
      const x = pad.left + slotW * i + slotW / 2;
      return `<text x="${x}" y="${height - 14}" text-anchor="middle" class="commute-axis-label">${escapeHtml(slot)}</text>`;
    })
    .join("");

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const v = maxY * t;
    const y = yScale(v);
    return `
      <line x1="${pad.left}" x2="${width - pad.right}" y1="${y}" y2="${y}" class="commute-grid" />
      <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" class="commute-axis-label">${v.toFixed(0)}</text>`;
  });

  const legend =
    groupByLocation && locations.length
      ? `<ul class="commute-legend" aria-label="Work locations">
          ${locations
            .map((id, i) => {
              const color = seriesColor(i);
              return `<li><span class="commute-legend-swatch" style="background:${color.stroke}"></span>${escapeHtml(
                locationLabels.get(id) || id
              )}</li>`;
            })
            .join("")}
        </ul>`
      : "";

  els.slotChart.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Min, max, and median commute minutes by time slot">
      ${ticks.join("")}
      ${bands}
      ${slotLabels}
      <text x="12" y="14" class="commute-axis-label">min</text>
    </svg>
    ${legend}`;

  // Histogram of all minute values (still overall for the filtered set)
  const allValues = rows.flatMap((r) => r.values || []);
  if (!allValues.length) {
    els.slotHistogram.innerHTML = "";
    return;
  }
  const binSize = 5;
  const maxVal = Math.max(...allValues);
  const binCount = Math.max(1, Math.ceil(maxVal / binSize));
  const bins = Array.from({ length: binCount }, (_, i) => ({
    start: i * binSize,
    end: (i + 1) * binSize,
    count: 0,
  }));
  for (const v of allValues) {
    const idx = Math.min(binCount - 1, Math.floor(v / binSize));
    bins[idx].count += 1;
  }
  const maxCount = Math.max(1, ...bins.map((b) => b.count));
  const hW = 720;
  const hH = 160;
  const hPad = { top: 10, right: 12, bottom: 28, left: 36 };
  const hInnerW = hW - hPad.left - hPad.right;
  const hInnerH = hH - hPad.top - hPad.bottom;
  const barW = hInnerW / bins.length;

  els.slotHistogram.innerHTML = `
    <h3 class="commute-subhead">Histogram (all filtered samples)</h3>
    <svg viewBox="0 0 ${hW} ${hH}" role="img" aria-label="Histogram of commute minutes">
      ${bins
        .map((bin, i) => {
          const barH = (bin.count / maxCount) * hInnerH;
          const x = hPad.left + i * barW;
          const y = hPad.top + hInnerH - barH;
          return `
            <rect x="${x + 1}" y="${y}" width="${Math.max(1, barW - 2)}" height="${barH}" class="commute-hist-bar" rx="2" />
            <text x="${x + barW / 2}" y="${hH - 8}" text-anchor="middle" class="commute-axis-label">${bin.start}</text>`;
        })
        .join("")}
      <text x="8" y="14" class="commute-axis-label">n</text>
    </svg>`;
}

function renderStatsTable(stats) {
  const groupByLocation = Boolean(stats?.groupByLocation);
  const rows = [];
  for (const row of stats?.bySlot || []) {
    rows.push(`
      <tr>
        <td>${escapeHtml(row.slot)}</td>
        ${
          groupByLocation
            ? `<td class="commute-loc-col">${escapeHtml(row.locationLabel || row.locationId || "—")}</td>`
            : ""
        }
        <td>${escapeHtml(directionLabel(row.direction))}</td>
        <td>${row.count}</td>
        <td>${fmtMinutes(row.median)}</td>
        <td>${fmtMinutes(row.average)}</td>
        <td>${fmtMinutes(row.min)}</td>
        <td>${fmtMinutes(row.max)}</td>
        <td>${fmtMinutes(row.p90)}</td>
      </tr>`);
  }
  for (const row of stats?.overall || []) {
    if (row.group === "all") continue;
    if (groupByLocation && !row.locationId) continue;
    if (!groupByLocation && row.locationId) continue;
    const label = row.locationId
      ? `${row.group === "morning" ? "Morning" : "Afternoon"} · ${row.locationLabel || row.locationId}`
      : row.group === "morning"
        ? "Overall morning"
        : "Overall afternoon";
    rows.push(`
      <tr class="commute-overall-row">
        <td colspan="${groupByLocation ? 3 : 2}"><strong>${escapeHtml(label)}</strong></td>
        <td>${row.count}</td>
        <td>${fmtMinutes(row.median)}</td>
        <td>${fmtMinutes(row.average)}</td>
        <td>${fmtMinutes(row.min)}</td>
        <td>${fmtMinutes(row.max)}</td>
        <td>${fmtMinutes(row.p90)}</td>
      </tr>`);
  }

  const colCount = groupByLocation ? 9 : 8;
  const head = document.querySelector("#stats-table thead tr");
  if (head) {
    head.innerHTML = groupByLocation
      ? `<th scope="col">Slot</th>
         <th scope="col">Work</th>
         <th scope="col">Direction</th>
         <th scope="col">n</th>
         <th scope="col">Median</th>
         <th scope="col">Avg</th>
         <th scope="col">Min</th>
         <th scope="col">Max</th>
         <th scope="col">P90</th>`
      : `<th scope="col">Slot</th>
         <th scope="col">Direction</th>
         <th scope="col">n</th>
         <th scope="col">Median</th>
         <th scope="col">Avg</th>
         <th scope="col">Min</th>
         <th scope="col">Max</th>
         <th scope="col">P90</th>`;
  }

  els.statsBody.innerHTML = rows.length
    ? rows.join("")
    : `<tr><td colspan="${colCount}" class="muted">No stats yet.</td></tr>`;
}

function sortedComparison(rows) {
  const list = [...(rows || [])];
  const { key, dir } = state.compareSort;
  list.sort((a, b) => {
    let av;
    let bv;
    if (key === "morning") {
      av = a.morningMedian ?? -1;
      bv = b.morningMedian ?? -1;
    } else if (key === "afternoon") {
      av = a.afternoonMedian ?? -1;
      bv = b.afternoonMedian ?? -1;
    } else if (key === "location") {
      av = a.locationLabel || "";
      bv = b.locationLabel || "";
    } else {
      av = a.houseAddress || a.houseSlug || "";
      bv = b.houseAddress || b.houseSlug || "";
    }
    if (typeof av === "string") return av.localeCompare(bv, "en", { sensitivity: "base" }) * dir;
    return (av - bv) * dir;
  });
  return list;
}

function renderComparison(stats) {
  const rows = sortedComparison(stats?.comparison);
  els.compareBody.innerHTML = rows.length
    ? rows
        .map(
          (row) => `
        <tr>
          <td>${escapeHtml(row.houseAddress || row.houseSlug)}</td>
          <td>${escapeHtml(row.locationLabel || row.locationId)}</td>
          <td>${fmtMinutes(row.morningMedian)}</td>
          <td>${fmtMinutes(row.afternoonMedian)}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="4" class="muted">No comparison data yet.</td></tr>`;
}

function renderSamples() {
  const rows = state.samples || [];
  els.samplesBody.innerHTML = rows.length
    ? rows
        .map((s) => {
          const mins =
            s.durationSeconds == null ? "—" : fmtMinutes(Number(s.durationSeconds) / 60);
          return `
          <tr>
            <td>${escapeHtml(s.houseAddress || s.houseSlug)}</td>
            <td>${escapeHtml(s.locationLabel || s.locationId)}</td>
            <td>${escapeHtml(s.localDate)}</td>
            <td>${escapeHtml(s.slot)}</td>
            <td>${mins}${s.error ? ` <span class="muted">(${escapeHtml(s.error)})</span>` : ""}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="muted">No samples yet.</td></tr>`;

  const page = Math.floor(state.samplesOffset / PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(state.samplesTotal / PAGE_SIZE));
  els.samplesPageLabel.textContent = `${state.samplesTotal} samples · page ${page} / ${pages}`;
  els.samplesPrev.disabled = state.samplesOffset <= 0;
  els.samplesNext.disabled = state.samplesOffset + PAGE_SIZE >= state.samplesTotal;

  const q = filterQuery();
  q.set("format", "csv");
  els.samplesCsv.href = `/api/commute/samples?${q.toString()}`;
}

async function loadResults() {
  const q = filterQuery();
  const stats = await api(`/api/commute/stats?${q.toString()}`);
  state.stats = stats;
  renderSlotChart(stats.distribution, { groupByLocation: Boolean(stats.groupByLocation) });
  renderStatsTable(stats);
  renderComparison(stats);

  const sampleParams = filterQuery();
  sampleParams.set("limit", String(PAGE_SIZE));
  sampleParams.set("offset", String(state.samplesOffset));
  const samples = await api(`/api/commute/samples?${sampleParams.toString()}`);
  state.samples = samples.samples || [];
  state.samplesTotal = samples.total || 0;
  renderSamples();
}

async function saveLocations() {
  readLocationDraftsFromDom();
  setStatus(els.locationsStatus, "Saving…");
  const existingIds = new Set(state.locations.map((l) => l.id));
  const keepIds = new Set();

  try {
    for (const draft of state.draftLocations) {
      const payload = {
        label: draft.label,
        address: draft.address,
        active: draft.active !== false,
      };
      if (!payload.address.trim()) continue;
      if (draft.id && existingIds.has(draft.id)) {
        const updated = await api(`/api/commute/locations/${encodeURIComponent(draft.id)}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        keepIds.add(updated.location.id);
      } else {
        const created = await api("/api/commute/locations", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        keepIds.add(created.location.id);
      }
    }
    for (const loc of state.locations) {
      if (!keepIds.has(loc.id)) {
        await api(`/api/commute/locations/${encodeURIComponent(loc.id)}`, { method: "DELETE" });
      }
    }
    const data = await api("/api/commute/locations?includeInactive=1");
    state.locations = data.locations || [];
    state.draftLocations = state.locations.map((l) => ({ ...l }));
    renderLocations();
    fillFilters();
    setStatus(els.locationsStatus, "Locations saved.", "ok");
    await loadResults();
  } catch (err) {
    setStatus(els.locationsStatus, err.message || "Save failed.", "error");
  }
}

async function saveSettings() {
  setStatus(els.settingsStatus, "Saving…");
  try {
    const settings = readSettingsFromDom();
    const data = await api("/api/commute/settings", {
      method: "PUT",
      body: JSON.stringify({ settings }),
    });
    state.settings = data.settings;
    fillSettingsForm();
    setStatus(els.settingsStatus, "Settings saved.", "ok");
  } catch (err) {
    setStatus(els.settingsStatus, err.message || "Save failed.", "error");
  }
}

async function runSampleNow() {
  setStatus(els.settingsStatus, "Sampling…");
  try {
    const data = await api("/api/commute/sample-now", { method: "POST", body: "{}" });
    if (!data.ok && data.reason === "api_key_missing") {
      setStatus(els.settingsStatus, data.provider?.message || "API key missing.", "error");
      return;
    }
    setStatus(
      els.settingsStatus,
      `Sampled ${data.inserted || 0} (skipped ${data.skipped || 0}).`,
      "ok"
    );
    state.samplesOffset = 0;
    await loadResults();
  } catch (err) {
    setStatus(els.settingsStatus, err.message || "Sample failed.", "error");
  }
}

function onLocationFilterChange(event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.type !== "checkbox") return;

  if (input.dataset.locationAll != null) {
    // All is sticky: unchecking it without picking specifics falls back to All.
    state.selectedLocationIds = null;
  } else if (input.dataset.locationId) {
    const id = input.dataset.locationId;
    if (isAllLocationsSelected()) {
      // From All, choosing a location focuses that one (even if the chip looked checked).
      state.selectedLocationIds = new Set([id]);
    } else {
      const next = new Set(selectedLocationIdList());
      if (input.checked) next.add(id);
      else next.delete(id);
      if (!next.size || next.size === state.locations.length) state.selectedLocationIds = null;
      else state.selectedLocationIds = next;
    }
  } else {
    return;
  }

  fillFilters();
  state.samplesOffset = 0;
  loadResults().catch((err) => console.error(err));
}

function wireEvents() {
  els.locationAdd.addEventListener("click", () => {
    readLocationDraftsFromDom();
    state.draftLocations.push(emptyLocationDraft());
    renderLocations();
  });

  els.locationsList.addEventListener("click", (event) => {
    const btn = event.target.closest(".commute-location-remove");
    if (!btn) return;
    readLocationDraftsFromDom();
    const index = Number(btn.dataset.index);
    state.draftLocations.splice(index, 1);
    renderLocations();
  });

  els.locationsSave.addEventListener("click", () => saveLocations());
  els.settingsSave.addEventListener("click", () => saveSettings());
  els.sampleNow.addEventListener("click", () => runSampleNow());

  els.filterHouse.addEventListener("change", () => {
    state.samplesOffset = 0;
    loadResults().catch((err) => console.error(err));
  });
  els.filterLocation.addEventListener("change", onLocationFilterChange);

  els.samplesPrev.addEventListener("click", () => {
    state.samplesOffset = Math.max(0, state.samplesOffset - PAGE_SIZE);
    loadResults().catch((err) => console.error(err));
  });
  els.samplesNext.addEventListener("click", () => {
    state.samplesOffset += PAGE_SIZE;
    loadResults().catch((err) => console.error(err));
  });

  document.querySelectorAll(".commute-sort").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.sort;
      if (state.compareSort.key === key) state.compareSort.dir *= -1;
      else state.compareSort = { key, dir: 1 };
      renderComparison(state.stats);
    });
  });
}

async function init() {
  wireEvents();
  // Local screenshot / demo runs only: ?demo=1 shows a banner (data still comes from the live API).
  if (new URLSearchParams(window.location.search).get("demo") === "1") {
    show(els.demoBanner, true);
  }
  const [settingsData, locationsData, housesData] = await Promise.all([
    api("/api/commute/settings"),
    api("/api/commute/locations?includeInactive=1"),
    fetchHouses(),
  ]);
  state.provider = settingsData.provider || locationsData.provider || {};
  state.settings = settingsData.settings;
  state.locations = locationsData.locations || [];
  state.draftLocations = state.locations.map((l) => ({ ...l }));
  state.houses = housesData.houses || [];
  state.interest = housesData.interest || { notInterested: [], pendingReactivation: [] };

  renderProviderNotice();
  renderLocations();
  fillSettingsForm();
  fillFilters();
  await loadResults();
}

init().catch((err) => {
  console.error(err);
  setStatus(els.settingsStatus, err.message || "Failed to load commute page.", "error");
});
