import {
  budgetDelta,
  escapeHtml,
  fetchHouses,
  formatDate,
  formatMoney,
  formatNumber,
  formatYear,
  hiddenInterestSlugs,
  houseAge,
  housesForDetailsSelect,
  isActiveHouse,
  isSoldStatus,
  pricePerSqft,
  schoolLevelLabel,
  schoolRatingClass,
  schoolRatingLabel,
  schoolsForHouse,
  setHouseUrl,
  show,
  slugFromLocation,
  statusClass,
  zillowHref,
} from "./common.js";
import { surveyEditUrl, surveyFillUrl } from "./survey-shared.js";
import { initSurveyFill } from "./survey-fill.js";
import {
  METRIC_CRITERION_IDS,
  SCHOOL_LEVEL_CRITERION_IDS,
  STATUS_ICONS,
  STATUS_LABELS,
  detailBoxStatus,
  hasOwnField,
  parseBooleanField,
  photoBorderClass,
  photoBorderColor,
  scoreHouse as scoreHousePrereqs,
  summaryText as prereqSummaryText,
} from "./prerequisites-shared.js";

const select = document.querySelector("#house-select");
const includeToggle = document.querySelector("#include-not-interested");
const sampleBanner = document.querySelector("#sample-banner");
const empty = document.querySelector("#empty");
const view = document.querySelector("#house-view");
const addressEl = document.querySelector("#address");
const statusEl = document.querySelector("#status");
const insideBadge = document.querySelector("#inside-badge");
const interestBadge = document.querySelector("#interest-badge");
const notInterestedBtn = document.querySelector("#not-interested-btn");
const budgetBanner = document.querySelector("#budget-banner");
const prereqSummaryEl = document.querySelector("#prereq-summary");
const metricsEl = document.querySelector("#metrics");
const photoEl = document.querySelector("#photo");
const photoFallback = document.querySelector("#photo-fallback");
const mediaCard = document.querySelector("#media-card");
const mapEl = document.querySelector("#house-map");
const mapPlaceholder = document.querySelector("#map-placeholder");
const mapPlaceholderText = document.querySelector("#map-placeholder-text");
const zillowCta = document.querySelector("#zillow-cta");
const canvas = document.querySelector("#price-chart");
const schoolsSection = document.querySelector("#section-schools");
const schoolsEmpty = document.querySelector("#schools-empty");
const schoolsList = document.querySelector("#schools-list");
const fillSurveyCta = document.querySelector("#fill-survey-cta");
const surveySectionFill = document.querySelector("#survey-section-fill");
const commuteSection = document.querySelector("#commute-section");
const commuteEmpty = document.querySelector("#commute-empty");
const commuteSummaryList = document.querySelector("#commute-summary-list");
const carouselRoot = document.querySelector("#house-carousel");
const carouselTrack = document.querySelector("#house-carousel-track");
const carouselPrev = document.querySelector("#carousel-prev");
const carouselNext = document.querySelector("#carousel-next");
const detailsToc = document.querySelector("#details-toc");

const STORAGE_KEY = "house-tracker:selected";
let commuteCache = { slug: "", locations: [] };
let prereqConfig = null;
let surveyFillApi = null;
let tocObserver = null;
let carouselHouses = [];

let chart;
let payload = {
  houses: [],
  budget: 700000,
  source: "sample",
  interest: { notInterested: [], pendingReactivation: [] },
  schools: [],
};

function metric(label, value, extra = "", prereqStatus = "") {
  const raw = prereqStatus && prereqStatus !== "off" ? prereqStatus : "";
  const status = detailBoxStatus(raw);
  const classes = ["metric", extra, status ? `prereq-${status}` : ""]
    .filter(Boolean)
    .join(" ");
  const cue =
    status && STATUS_ICONS[status]
      ? `<span class="prereq-cue" title="${escapeHtml(STATUS_LABELS[status] || status)}" aria-label="${escapeHtml(
          STATUS_LABELS[status] || status
        )}">${STATUS_ICONS[status]}</span>`
      : "";
  return `<article class="${classes}"${status ? ` data-prereq-status="${status}"` : ""}>
    <span class="label">${escapeHtml(label)}${cue}</span>
    <div class="value">${value}</div>
  </article>`;
}

function prereqStatusForMetric(label, scored) {
  if (!scored?.byId) return "";
  const id = METRIC_CRITERION_IDS[label];
  if (!id) return "";
  return scored.byId[id]?.status || "";
}

function renderPrereqSummary(scored) {
  if (!prereqSummaryEl) return;
  const text = prereqSummaryText(scored?.summary);
  if (!text) {
    prereqSummaryEl.hidden = true;
    prereqSummaryEl.textContent = "";
    return;
  }
  prereqSummaryEl.hidden = false;
  prereqSummaryEl.textContent = text;
}

function renderPhotoBorder(scored) {
  if (!mediaCard) return;
  mediaCard.classList.remove(
    "prereq-photo-border",
    "prereq-photo-border-green",
    "prereq-photo-border-yellow",
    "prereq-photo-border-red"
  );
  delete mediaCard.dataset.prereqBorder;
  const color = photoBorderColor(scored);
  const classes = photoBorderClass(color);
  if (!classes) return;
  for (const name of classes.split(/\s+/)) {
    if (name) mediaCard.classList.add(name);
  }
  mediaCard.dataset.prereqBorder = color;
}

async function loadPrerequisites() {
  try {
    const res = await fetch("/api/prerequisites");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not load prerequisites.");
    prereqConfig = data;
  } catch {
    prereqConfig = null;
  }
}

function trimHistory(history) {
  const items = Array.isArray(history) ? history.slice() : [];
  while (items.length && items[0]?.price == null) items.shift();
  while (items.length && items[items.length - 1]?.price == null) items.pop();
  return items;
}

const Leaflet = window.L;

const mapPin = Leaflet.divIcon({
  className: "osm-pin",
  iconSize: [28, 42],
  iconAnchor: [14, 42],
  popupAnchor: [0, -36],
});

let leafletMap = null;
let leafletMarker = null;

function setZillowButton(house) {
  const href = zillowHref(house);
  if (!href) {
    zillowCta.classList.add("hidden");
    zillowCta.removeAttribute("href");
    return;
  }
  zillowCta.href = href;
  zillowCta.classList.remove("hidden");
}

function hideMap() {
  if (leafletMarker) {
    leafletMarker.remove();
    leafletMarker = null;
  }
  if (leafletMap) {
    leafletMap.remove();
    leafletMap = null;
  }
  if (!mapEl) return;
  mapEl.replaceChildren();
  mapEl.hidden = true;
  mapEl.classList.add("hidden");
  if (mapPlaceholder) {
    mapPlaceholder.hidden = false;
    mapPlaceholder.classList.remove("hidden");
  }
}

function showMap(lat, lon, address) {
  if (!mapEl || !mapPlaceholder) return;
  mapPlaceholder.hidden = true;
  mapPlaceholder.classList.add("hidden");
  mapEl.hidden = false;
  mapEl.classList.remove("hidden");
  mapEl.title = address ? `Map of ${address}` : "Map of the selected house";
  if (leafletMap) {
    leafletMap.remove();
    leafletMap = null;
    leafletMarker = null;
    mapEl.replaceChildren();
  }
  void mapEl.offsetWidth;
  leafletMap = Leaflet.map(mapEl, { scrollWheelZoom: false, attributionControl: true });
  Leaflet.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(leafletMap);
  leafletMap.setView([lat, lon], 16);
  leafletMarker = Leaflet.marker([lat, lon], { icon: mapPin, title: address || "House" }).addTo(leafletMap);
  leafletMap.invalidateSize();
  requestAnimationFrame(() => leafletMap && leafletMap.invalidateSize());
}

async function resolveCoords(house) {
  if (house.coords && Number.isFinite(Number(house.coords.lat)) && Number.isFinite(Number(house.coords.lon))) {
    return { lat: Number(house.coords.lat), lon: Number(house.coords.lon) };
  }
  if (house.coords === null) return null;
  if (!house.address) return null;
  try {
    const res = await fetch(`/api/geocode?address=${encodeURIComponent(house.address)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.coords) return null;
    return data.coords;
  } catch {
    return null;
  }
}

let mediaGen = 0;
let locationGen = 0;

function setMedia(house) {
  mediaGen += 1;
  const gen = mediaGen;
  setZillowButton(house);
  const url = house.photoUrl;

  if (!url) {
    photoEl.hidden = true;
    photoEl.classList.add("hidden");
    photoEl.removeAttribute("src");
    photoEl.alt = "";
    photoFallback.classList.add("visible");
    return;
  }

  photoFallback.classList.remove("visible");
  photoEl.hidden = false;
  photoEl.classList.remove("hidden");
  photoEl.alt = house.address ? `Photo of ${house.address}` : "House photo";
  photoEl.onload = () => {
    if (gen !== mediaGen) return;
    photoFallback.classList.remove("visible");
    photoEl.hidden = false;
  };
  photoEl.onerror = () => {
    if (gen !== mediaGen) return;
    photoEl.hidden = true;
    photoEl.classList.add("hidden");
    photoEl.removeAttribute("src");
    photoFallback.classList.add("visible");
  };
  photoEl.src = url;
}

async function setLocationMap(house) {
  locationGen += 1;
  const gen = locationGen;
  hideMap();
  if (mapPlaceholderText) mapPlaceholderText.textContent = "Looking up this address on the map…";
  const coords = await resolveCoords(house);
  if (gen !== locationGen) return;
  if (coords) {
    showMap(coords.lat, coords.lon, house.address);
    return;
  }
  if (mapPlaceholderText) mapPlaceholderText.textContent = "We couldn’t place this address on the map.";
}

function renderChart(house, budget) {
  const history = trimHistory(house.priceHistory);
  if (chart) {
    chart.destroy();
    chart = null;
  }

  const labels = history.map((row) => formatDate(row.week));
  const prices = history.map((row) => (row.price == null ? null : Number(row.price)));
  const budgetLine = history.map(() => budget);
  const compact = window.matchMedia("(max-width: 839px)").matches;

  chart = new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "List price",
          data: prices,
          spanGaps: false,
          borderColor: "#2c4a3e",
          backgroundColor: "rgba(44, 74, 62, 0.12)",
          fill: true,
          tension: 0.15,
          pointRadius: compact ? 3 : 4,
          pointHoverRadius: compact ? 5 : 6,
          borderWidth: 2.5,
        },
        {
          label: `Budget (${formatMoney(budget)})`,
          data: budgetLine,
          spanGaps: true,
          borderColor: "#c2410c",
          borderDash: [7, 5],
          pointRadius: 0,
          pointHoverRadius: 0,
          borderWidth: 2,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          labels: {
            boxWidth: compact ? 12 : 16,
            boxHeight: compact ? 12 : 16,
            padding: compact ? 10 : 12,
            font: { family: "Outfit, sans-serif", size: compact ? 12 : 13 },
          },
        },
        tooltip: {
          callbacks: {
            title(items) {
              const row = history[items[0]?.dataIndex];
              return row ? formatDate(row.week) : "";
            },
            label(ctx) {
              if (ctx.datasetIndex === 1) return `Budget: ${formatMoney(budget)}`;
              if (ctx.parsed.y == null) return "Not listed that week";
              return `Price: ${formatMoney(ctx.parsed.y)}`;
            },
          },
        },
      },
      layout: {
        padding: compact ? { top: 4, right: 6, bottom: 0, left: 0 } : 0,
      },
      scales: {
        x: {
          ticks: {
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: compact ? 4 : 8,
            font: { family: "Outfit, sans-serif", size: compact ? 10 : 11 },
          },
          grid: { display: false },
        },
        y: {
          ticks: {
            callback: (value) => {
              if (!compact) return formatMoney(value);
              const n = Number(value);
              if (Math.abs(n) >= 1000) return `$${Math.round(n / 1000)}k`;
              return formatMoney(n);
            },
            font: { family: "Outfit, sans-serif", size: compact ? 10 : 11 },
            maxTicksLimit: compact ? 5 : 8,
          },
          grace: "8%",
        },
      },
    },
  });
}

function hiddenSet() {
  return hiddenInterestSlugs(payload.interest);
}

function activeHouses() {
  return housesForDetailsSelect(payload.houses || [], payload.interest);
}

function selectedHouse() {
  const houses = payload.houses || [];
  return (
    houses.find((h) => h.slug === select.value) ||
    activeHouses()[0] ||
    houses[0]
  );
}

function fillSelect(houses, preferred) {
  select.innerHTML = houses
    .map((house) => {
      const hidden = hiddenSet().has(house.slug);
      const sold = isSoldStatus(house.status);
      const suffix = hidden ? " (not interested)" : sold ? " (sold)" : "";
      return `<option value="${escapeHtml(house.slug)}">${escapeHtml(
        (house.address || house.slug) + suffix
      )}</option>`;
    })
    .join("");
  const match = houses.some((h) => h.slug === preferred);
  if (match) select.value = preferred;
}

function renderInterestUi(house) {
  const status = house.interestStatus || (hiddenSet().has(house.slug) ? "notInterested" : "active");
  const pending = status === "pendingReactivation";
  const notInterested = status === "notInterested" || pending;
  interestBadge.classList.toggle("hidden", !notInterested);
  if (pending) {
    interestBadge.textContent = "Checking if still active…";
  } else if (notInterested) {
    const entry = (payload.interest?.notInterested || []).find((item) => item.slug === house.slug);
    interestBadge.textContent = entry?.since
      ? `No longer interested · ${formatDate(entry.since)}`
      : "No longer interested";
  }
  show(notInterestedBtn, !notInterested && !isSoldStatus(house.status));
}

function schoolRowHtml(school, scored) {
  const ratingText = schoolRatingLabel(school.rating);
  const ratingClass = schoolRatingClass(school.rating);
  const ratingInner = /^https?:\/\//i.test(String(school.ratingSource || ""))
    ? `<a href="${escapeHtml(school.ratingSource)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ratingText)}</a>`
    : escapeHtml(ratingText);
  const district = school.district ? escapeHtml(school.district) : "District unknown";
  const criterionId = SCHOOL_LEVEL_CRITERION_IDS[school.level];
  const prereqStatus = criterionId && scored?.byId?.[criterionId]?.status;
  const raw = prereqStatus && prereqStatus !== "off" ? prereqStatus : "";
  const status = detailBoxStatus(raw);
  const classes = ["school-row", status ? `prereq-${status}` : ""].filter(Boolean).join(" ");
  const cue =
    status && STATUS_ICONS[status]
      ? `<span class="prereq-cue" title="${escapeHtml(STATUS_LABELS[status] || status)}" aria-label="${escapeHtml(
          STATUS_LABELS[status] || status
        )}">${STATUS_ICONS[status]}</span>`
      : "";
  return `<li class="${classes}"${status ? ` data-prereq-status="${status}"` : ""}>
    <div>
      <p class="school-row-name">${escapeHtml(school.name)}${cue}</p>
      <p class="school-row-meta">${escapeHtml(schoolLevelLabel(school.level))} · ${district}</p>
    </div>
    <span class="pill school-rating ${ratingClass}">${ratingInner}</span>
  </li>`;
}

function renderSchools(house, scored) {
  const schools = schoolsForHouse(house, payload.schools);
  if (schoolsEmpty) schoolsEmpty.hidden = schools.length > 0;
  if (schoolsSection) schoolsSection.hidden = false;
  schoolsList.innerHTML = schools.map((school) => schoolRowHtml(school, scored)).join("");
}

function renderSurveySection(house) {
  const href = surveyFillUrl(house.slug);
  if (fillSurveyCta) fillSurveyCta.href = href;
  if (surveySectionFill) surveySectionFill.href = surveyEditUrl();
  // Background poll / re-render must not wipe unsaved answers or collapse open cards.
  if (surveyFillApi && surveyFillApi.getSlug() === house.slug) return;
  if (surveyFillApi) surveyFillApi.loadHouse(house.slug);
}

function streetTitle(house) {
  const address = String(house.address || house.slug || "").trim();
  const comma = address.indexOf(",");
  return comma > 0 ? address.slice(0, comma).trim() : address;
}

function renderCarousel(houses, selectedSlug) {
  carouselHouses = houses || [];
  if (!carouselRoot || !carouselTrack) return;
  if (!carouselHouses.length) {
    carouselRoot.hidden = true;
    carouselTrack.innerHTML = "";
    return;
  }
  carouselRoot.hidden = false;
  carouselTrack.innerHTML = carouselHouses
    .map((house) => {
      const selected = house.slug === selectedSlug;
      const photo = house.photoUrl
        ? `<img src="${escapeHtml(house.photoUrl)}" alt="" loading="lazy" />`
        : `<div class="house-card-photo-empty" aria-hidden="true"><img src="/img/placeholder.svg" alt="" /></div>`;
      return `<button type="button" class="house-card${selected ? " is-selected" : ""}" data-slug="${escapeHtml(
        house.slug
      )}" aria-pressed="${selected ? "true" : "false"}">
        <span class="house-card-title">${escapeHtml(streetTitle(house))}</span>
        <span class="house-card-photo">${photo}</span>
      </button>`;
    })
    .join("");
  const selectedCard = carouselTrack.querySelector(".house-card.is-selected");
  if (selectedCard) {
    requestAnimationFrame(() => scrollChildIntoTrack(carouselTrack, selectedCard));
  }
  updateCarouselButtons();
}

/** Scroll only within a horizontal track — never the page (iOS scrollIntoView can widen the viewport). */
function scrollChildIntoTrack(track, child, { smooth = true } = {}) {
  if (!track || !child) return;
  const trackRect = track.getBoundingClientRect();
  const childRect = child.getBoundingClientRect();
  const delta =
    childRect.left - trackRect.left - (trackRect.width - childRect.width) / 2;
  const next = Math.max(0, Math.min(track.scrollWidth - track.clientWidth, track.scrollLeft + delta));
  track.scrollTo({ left: next, behavior: smooth ? "smooth" : "auto" });
}

function updateCarouselButtons() {
  if (!carouselTrack || !carouselPrev || !carouselNext) return;
  const max = carouselTrack.scrollWidth - carouselTrack.clientWidth;
  const left = carouselTrack.scrollLeft;
  carouselPrev.disabled = left <= 4;
  carouselNext.disabled = left >= max - 4;
}

function scrollCarousel(dir) {
  if (!carouselTrack) return;
  const amount = Math.max(180, Math.floor(carouselTrack.clientWidth * 0.75));
  carouselTrack.scrollBy({ left: dir * amount, behavior: "smooth" });
}

function bindCarousel() {
  if (!carouselTrack) return;
  carouselPrev?.addEventListener("click", () => scrollCarousel(-1));
  carouselNext?.addEventListener("click", () => scrollCarousel(1));
  carouselTrack.addEventListener("scroll", () => updateCarouselButtons(), { passive: true });
  carouselTrack.addEventListener("click", (event) => {
    const card = event.target.closest(".house-card");
    if (!card?.dataset.slug) return;
    selectHouse(card.dataset.slug, { replace: false });
  });
  window.addEventListener("resize", () => updateCarouselButtons());
}

function setActiveToc(sectionId) {
  if (!detailsToc) return;
  let activeLink = null;
  for (const link of detailsToc.querySelectorAll("a[data-section]")) {
    const active = link.dataset.section === sectionId;
    link.classList.toggle("is-active", active);
    if (active) {
      link.setAttribute("aria-current", "true");
      activeLink = link;
    } else {
      link.removeAttribute("aria-current");
    }
  }
  if (activeLink && detailsToc.scrollWidth > detailsToc.clientWidth + 4) {
    scrollChildIntoTrack(detailsToc, activeLink, { smooth: true });
  }
}

function stickyOffsetPx() {
  const header = document.querySelector(".site-header");
  const side = document.querySelector(".details-side");
  const headerH = header?.getBoundingClientRect().height || 60;
  const tocH = side?.getBoundingClientRect().height || 52;
  const narrow = window.matchMedia("(max-width: 860px)").matches;
  return narrow ? headerH + tocH + 8 : headerH + 12;
}

function scrollToSection(target) {
  if (!target) return;
  const top = window.scrollY + target.getBoundingClientRect().top - stickyOffsetPx();
  window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
}

function bindSectionNav() {
  if (!detailsToc) return;
  detailsToc.addEventListener("click", (event) => {
    const link = event.target.closest("a[href^='#']");
    if (!link) return;
    const id = link.getAttribute("href")?.slice(1);
    const target = id ? document.getElementById(id) : null;
    if (!target) return;
    event.preventDefault();
    scrollToSection(target);
    setActiveToc(link.dataset.section || id?.replace(/^section-/, "") || "");
    history.replaceState(history.state, "", `#${id}`);
  });

  const sections = [...document.querySelectorAll(".details-section[data-section]")];
  if (!sections.length || typeof IntersectionObserver !== "function") return;
  if (tocObserver) tocObserver.disconnect();
  tocObserver = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
      if (!visible[0]) return;
      const section = visible[0].target.dataset.section;
      if (section) setActiveToc(section);
    },
    {
      rootMargin: `-${Math.round(stickyOffsetPx())}px 0px -55% 0px`,
      threshold: [0.08, 0.2, 0.4, 0.65],
    }
  );
  for (const section of sections) tocObserver.observe(section);
}

function renderHouse(house) {
  const budget = payload.budget || 700000;
  const delta = budgetDelta(house.listPrice, budget);
  addressEl.textContent = house.address || house.slug || "Unknown address";
  statusEl.textContent = house.status || "Status unknown";
  statusEl.className = `pill ${statusClass(house.status)}`;

  const inside = Array.isArray(house.inside) ? house.inside.filter(Boolean) : [];
  insideBadge.classList.toggle("hidden", inside.length === 0);
  if (inside.length) {
    insideBadge.textContent = `Inside: ${inside.join(", ")}`;
  }

  renderInterestUi(house);
  setZillowButton(house);

  if (delta) {
    budgetBanner.hidden = false;
    budgetBanner.className = `banner ${delta.kind}`;
    budgetBanner.textContent = delta.text;
  } else {
    budgetBanner.hidden = true;
  }

  const listingHref = zillowHref(house);
  const zillowSafe = listingHref
    ? `<a href="${escapeHtml(listingHref)}" target="_blank" rel="noopener noreferrer">View on Zillow</a>`
    : "No listing link";

  const scored = prereqConfig
    ? scoreHousePrereqs(house, prereqConfig, { schools: payload.schools })
    : null;
  renderPrereqSummary(scored);
  renderPhotoBorder(scored);

  const priceClass = delta ? `price ${delta.kind}` : "price";
  const rows = [
    metric("List price", escapeHtml(formatMoney(house.listPrice)), priceClass, prereqStatusForMetric("List price", scored)),
    metric("Status", escapeHtml(house.status || "—")),
    metric("Beds", formatNumber(house.beds), "", prereqStatusForMetric("Beds", scored)),
    metric("Baths", formatNumber(house.baths), "", prereqStatusForMetric("Baths", scored)),
    metric("Square feet", formatNumber(house.sqft), "", prereqStatusForMetric("Square feet", scored)),
    metric("Price / sq ft", escapeHtml(pricePerSqft(house))),
    metric("Year built", formatYear(house.yearBuilt), "", prereqStatusForMetric("Year built", scored)),
    metric("Age", escapeHtml(houseAge(house.yearBuilt)), "", prereqStatusForMetric("Age", scored)),
    metric("Lot acres", house.lotAcres == null ? "—" : escapeHtml(house.lotAcres), "", prereqStatusForMetric("Lot acres", scored)),
  ];

  if (hasOwnField(house, "garageSpaces")) {
    rows.push(
      metric(
        "Garage / parking",
        formatNumber(house.garageSpaces),
        "",
        prereqStatusForMetric("Garage / parking", scored)
      )
    );
  } else if (prereqConfig?.criteria?.some((c) => c.id === "garage" && c.enabled)) {
    // Enabled garage prereq with no field → show neutral box so missing data is visible.
    rows.push(
      metric("Garage / parking", "—", "", prereqStatusForMetric("Garage / parking", scored) || "neutral")
    );
  }

  if (hasOwnField(house, "hoaMonthly")) {
    rows.push(
      metric("HOA / mo", escapeHtml(formatMoney(house.hoaMonthly)), "", prereqStatusForMetric("HOA / mo", scored))
    );
  }

  if (hasOwnField(house, "stories")) {
    rows.push(metric("Stories", formatNumber(house.stories), "", prereqStatusForMetric("Stories", scored)));
  }

  if (hasOwnField(house, "hasPool")) {
    const pool = parseBooleanField(house.hasPool);
    const poolText = pool == null ? "—" : pool ? "Yes" : "No";
    rows.push(metric("Pool", poolText, "", prereqStatusForMetric("Pool", scored)));
  }

  if (hasOwnField(house, "propertyTaxAnnual")) {
    rows.push(
      metric(
        "Property tax / yr",
        escapeHtml(formatMoney(house.propertyTaxAnnual)),
        "",
        prereqStatusForMetric("Property tax / yr", scored)
      )
    );
  }

  if (hasOwnField(house, "daysOnMarket")) {
    rows.push(metric("Days on market", formatNumber(house.daysOnMarket)));
  }

  rows.push(
    metric("Last updated", escapeHtml(formatDate(house.lastUpdated))),
    metric("Zillow", zillowSafe)
  );

  metricsEl.innerHTML = rows.join("");

  renderSchools(house, scored);
  setMedia(house);
  setLocationMap(house);
  renderChart(house, budget);
  renderSurveySection(house);
  renderCarousel(
    housesForDetailsSelect(payload.houses || [], payload.interest, house.slug),
    house.slug
  );
  if (commuteCache.slug === house.slug) renderCommuteSummary(house);
  else {
    loadCommuteSummary(house.slug).then(() => {
      if (selectedHouse()?.slug === house.slug) renderCommuteSummary(house);
    });
  }
}

async function loadCommuteSummary(slug) {
  try {
    const res = await fetch(`/api/commute/summary/${encodeURIComponent(slug)}`);
    if (!res.ok) throw new Error("commute summary failed");
    const data = await res.json();
    commuteCache = { slug, locations: data.locations || [] };
  } catch {
    commuteCache = { slug, locations: [] };
  }
}

function renderCommuteSummary(house) {
  if (!commuteSection) return;
  const locations = commuteCache.slug === house.slug ? commuteCache.locations : [];
  commuteSection.hidden = false;
  if (!locations.length) {
    if (commuteEmpty) commuteEmpty.hidden = false;
    if (commuteSummaryList) commuteSummaryList.hidden = true;
    return;
  }
  if (commuteEmpty) commuteEmpty.hidden = true;
  if (commuteSummaryList) commuteSummaryList.hidden = false;
  commuteSummaryList.innerHTML = locations
    .map((loc) => {
      const morning =
        loc.morningMedianMinutes == null ? "—" : `${Number(loc.morningMedianMinutes).toFixed(0)} min`;
      const afternoon =
        loc.afternoonMedianMinutes == null
          ? "—"
          : `${Number(loc.afternoonMedianMinutes).toFixed(0)} min`;
      return `
        <li class="commute-summary-row">
          <span class="commute-summary-label">${escapeHtml(loc.locationLabel || "Work")}</span>
          <span class="commute-summary-meta">Morning ${escapeHtml(morning)}</span>
          <span class="commute-summary-meta">Afternoon ${escapeHtml(afternoon)}</span>
        </li>`;
    })
    .join("");
}

function preferredSlug(allHouses) {
  const fromUrl = slugFromLocation();
  if (fromUrl && allHouses.some((house) => house.slug === fromUrl)) return fromUrl;
  const active = allHouses.filter((house) => isActiveHouse(house, payload.interest));
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored && active.some((house) => house.slug === stored)) return stored;
  return active[0]?.slug || "";
}

function renderAll() {
  const all = payload.houses || [];
  sampleBanner.hidden = payload.source !== "sample";
  const fromUrl = slugFromLocation();
  if (fromUrl && hiddenSet().has(fromUrl)) {
    includeToggle.checked = true;
  }
  const preferred = preferredSlug(all);
  const houses = housesForDetailsSelect(all, payload.interest, preferred);
  if (!houses.length) {
    show(empty, true);
    show(view, false);
    setHouseUrl("", { replace: true });
    return;
  }
  show(empty, false);
  show(view, true);
  fillSelect(houses, preferred);
  const house = selectedHouse();
  if (house) {
    localStorage.setItem(STORAGE_KEY, house.slug);
    setHouseUrl(house.slug, { replace: true });
    renderHouse(house);
  }
}

function selectHouse(slug, { replace = true } = {}) {
  const all = payload.houses || [];
  if (!all.some((house) => house.slug === slug)) return;
  if (hiddenSet().has(slug)) includeToggle.checked = true;
  fillSelect(housesForDetailsSelect(all, payload.interest, slug), slug);
  if (![...select.options].some((option) => option.value === slug)) return;
  select.value = slug;
  localStorage.setItem(STORAGE_KEY, slug);
  setHouseUrl(slug, { replace });
  const house = selectedHouse();
  if (house) renderHouse(house);
}

select.addEventListener("change", () => {
  selectHouse(select.value, { replace: false });
});

includeToggle.addEventListener("change", () => {
  const current = select.value;
  renderAll();
  if (current && [...select.options].some((option) => option.value === current)) {
    selectHouse(current);
  }
});

window.addEventListener("popstate", () => {
  const slug = slugFromLocation();
  if (slug) selectHouse(slug);
  else renderAll();
});

notInterestedBtn.addEventListener("click", async () => {
  const house = selectedHouse();
  if (!house) return;
  const label = house.address || house.slug;
  if (!window.confirm(`Move ${label} to No longer interested?`)) return;
  notInterestedBtn.disabled = true;
  try {
    const res = await fetch("/api/interest/not-interested", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: house.slug }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      window.alert(data.error || "Could not update interest.");
      return;
    }
    payload.interest = data.interest;
    const updated = payload.houses.find((item) => item.slug === house.slug);
    if (updated) updated.interestStatus = "notInterested";
    if (!includeToggle.checked) {
      const remaining = activeHouses().filter((item) => item.slug !== house.slug);
      if (remaining[0]) setHouseUrl(remaining[0].slug);
      else setHouseUrl("");
    }
    renderAll();
  } catch {
    window.alert("Could not reach the local server.");
  } finally {
    notInterestedBtn.disabled = false;
  }
});

async function load() {
  try {
    const [next] = await Promise.all([fetchHouses(), loadPrerequisites()]);
    const keepSlug = select.value || slugFromLocation();
    payload = next;
    renderAll();
    if (keepSlug && [...select.options].some((option) => option.value === keepSlug)) {
      selectHouse(keepSlug);
    }
  } catch (err) {
    sampleBanner.hidden = false;
    sampleBanner.className = "banner error";
    sampleBanner.textContent = err.message;
  }
}

surveyFillApi = initSurveyFill();
bindCarousel();
bindSectionNav();
load();
setInterval(load, 30000);
