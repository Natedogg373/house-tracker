export const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export const moneyExact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

export const HOUSE_COLORS = [
  "#c2410c",
  "#1d4ed8",
  "#7c3aed",
  "#0f766e",
  "#b45309",
  "#be123c",
  "#365314",
  "#0369a1",
  "#9f1239",
  "#4338ca",
  "#047857",
  "#a16207",
  "#6d28d9",
  "#b91c1c",
  "#0e7490",
];

export function formatMoney(value) {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  const n = Number(value);
  return Number.isInteger(n) ? money.format(n) : moneyExact.format(n);
}

export function formatNumber(value, suffix = "") {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  return `${Number(value).toLocaleString("en-US")}${suffix}`;
}

export function formatYear(value) {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  return String(Math.round(Number(value)));
}

export function formatDate(value) {
  if (!value) return "—";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function houseAge(yearBuilt, now = new Date()) {
  if (yearBuilt == null || Number.isNaN(Number(yearBuilt))) return "—";
  const age = now.getFullYear() - Number(yearBuilt);
  if (age < 0) return "—";
  if (age === 1) return "1 year";
  return `${age} years`;
}

export function pricePerSqft(house) {
  if (house.pricePerSqft != null && !Number.isNaN(Number(house.pricePerSqft))) {
    return `${formatMoney(house.pricePerSqft)} / sq ft`;
  }
  if (house.listPrice && house.sqft) {
    return `${formatMoney(Math.round(Number(house.listPrice) / Number(house.sqft)))} / sq ft`;
  }
  return "—";
}

export function budgetDelta(listPrice, budget) {
  if (listPrice == null || Number.isNaN(Number(listPrice))) return null;
  const delta = Number(listPrice) - Number(budget);
  if (delta > 0) {
    return { kind: "over", text: `Over budget by ${formatMoney(delta)}` };
  }
  if (delta < 0) {
    return { kind: "under", text: `Under budget by ${formatMoney(Math.abs(delta))}` };
  }
  return { kind: "at", text: `Right at the ${formatMoney(budget)} budget` };
}

export function statusClass(status) {
  const value = String(status || "").toLowerCase();
  if (/\bsold\b/.test(value)) return "sold";
  if (value.includes("pending")) return "pending";
  if (value.includes("contingent")) return "contingent";
  if (value.includes("sale") || value.includes("listed") || value.includes("active")) return "sale";
  return "";
}

export function isSoldStatus(status) {
  return /\bsold\b/i.test(String(status || "").trim());
}

export function zillowHref(house) {
  const listing = String(house?.zillowUrl || "").trim();
  if (/^https?:\/\//i.test(listing)) return listing;
  const address = String(house?.address || "").trim();
  if (!address) return "";
  return `https://www.zillow.com/homes/${encodeURIComponent(address)}_rb/`;
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function show(el, on) {
  el.classList.toggle("hidden", !on);
}

export async function fetchHouses() {
  const res = await fetch("/api/houses");
  if (!res.ok) throw new Error("Could not load houses.");
  return res.json();
}

/**
 * House Details home URL. Prefers the brand link so a future BASE_PATH
 * (e.g. /house) does not require hard-coded absolute-root paths here.
 */
export function detailsHomeUrl() {
  const hasWindow = typeof window !== "undefined" && window.location?.href;
  const base = hasWindow ? window.location.href : "http://localhost/";
  if (typeof document !== "undefined") {
    const brandHref = document.querySelector(".brand")?.getAttribute("href");
    if (brandHref && !/^https?:/i.test(brandHref) && !brandHref.startsWith("//")) {
      try {
        return new URL(brandHref, base);
      } catch {
        /* fall through */
      }
    }
  }
  // Node unit tests (and any non-DOM caller) have no document/window.
  return new URL("/", base);
}

export function detailsUrl(slug) {
  const url = detailsHomeUrl();
  url.search = "";
  url.hash = "";
  if (slug) url.searchParams.set("house", slug);
  return `${url.pathname}${url.search}`;
}

export function slugFromLocation(location = window.location) {
  return new URLSearchParams(location.search).get("house") || "";
}

export function setHouseUrl(slug, { replace = true } = {}) {
  const url = detailsHomeUrl();
  url.search = "";
  url.hash = "";
  if (slug) url.searchParams.set("house", slug);
  const method = replace ? "replaceState" : "pushState";
  history[method]({ house: slug || "" }, "", `${url.pathname}${url.search}${url.hash}`);
}

export function hiddenInterestSlugs(interest) {
  const slugs = new Set();
  for (const entry of interest?.notInterested || []) slugs.add(entry.slug);
  for (const entry of interest?.pendingReactivation || []) slugs.add(entry.slug);
  return slugs;
}

export function isActiveHouse(house, interest) {
  if (!house) return false;
  if (isSoldStatus(house.status)) return false;
  return !hiddenInterestSlugs(interest).has(house.slug);
}

/**
 * Parse a leading street number for numeric address sorting.
 * "14007 Foo St" → { number: 14007, rest: "Foo St" }; no leading digits → Infinity.
 */
export function streetNumberParts(address) {
  const text = String(address || "").trim();
  const match = text.match(/^(\d+)/);
  if (!match) return { number: Number.POSITIVE_INFINITY, rest: text };
  const number = Number(match[1]);
  const rest = text.slice(match[0].length).replace(/^[\s,.-]+/, "").trim();
  return {
    number: Number.isFinite(number) ? number : Number.POSITIVE_INFINITY,
    rest,
  };
}

/** Compare houses by leading street number ascending, then street name. */
export function compareHousesByStreetNumber(a, b) {
  const pa = streetNumberParts(a?.address || a?.slug || "");
  const pb = streetNumberParts(b?.address || b?.slug || "");
  if (pa.number !== pb.number) return pa.number - pb.number;
  const byRest = pa.rest.localeCompare(pb.rest, "en", { sensitivity: "base" });
  if (byRest !== 0) return byRest;
  return String(a?.slug || "").localeCompare(String(b?.slug || ""), "en", { sensitivity: "base" });
}

export function sortHousesByStreetNumber(houses) {
  return [...(houses || [])].sort(compareHousesByStreetNumber);
}

/** Active houses for House Details dropdown; optionally keep one graveyard house as the selected entry. */
export function housesForDetailsSelect(houses, interest, currentSlug = "") {
  const list = Array.isArray(houses) ? houses : [];
  const active = sortHousesByStreetNumber(list.filter((house) => isActiveHouse(house, interest)));
  const slug = String(currentSlug || "");
  if (!slug) return active;
  const current = list.find((house) => house.slug === slug);
  if (!current || isActiveHouse(current, interest)) return active;
  if (active.some((house) => house.slug === slug)) return active;
  return sortHousesByStreetNumber([...active, current]);
}

export function houseLatLng(house) {
  const lat = Number(house?.lat ?? house?.coords?.lat);
  const lng = Number(house?.lng ?? house?.lon ?? house?.coords?.lng ?? house?.coords?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

export function colorForIndex(index) {
  return HOUSE_COLORS[index % HOUSE_COLORS.length];
}

export function schoolLevelLabel(level) {
  if (level === "elementary") return "Elementary";
  if (level === "middle") return "Middle";
  if (level === "high") return "High";
  return "School";
}

export { schoolRatingClass } from "./school-colors.js";

export function schoolRatingLabel(rating) {
  if (rating == null || rating === "" || Number.isNaN(Number(rating))) return "Not rated";
  return `${Number(rating)}/10`;
}

const SCHOOL_LEVEL_ORDER = { elementary: 0, middle: 1, high: 2 };

export function sortSchoolsByLevel(schools) {
  return [...(schools || [])].sort((a, b) => {
    const da = SCHOOL_LEVEL_ORDER[a?.level] ?? 99;
    const db = SCHOOL_LEVEL_ORDER[b?.level] ?? 99;
    if (da !== db) return da - db;
    return String(a?.name || "").localeCompare(String(b?.name || ""), "en", { sensitivity: "base" });
  });
}

export function schoolsForHouse(house, schools) {
  const ids = Array.isArray(house?.schoolIds) ? house.schoolIds : [];
  const byId = new Map((schools || []).map((school) => [school.id, school]));
  const found = [];
  for (const id of ids) {
    const school = byId.get(id);
    if (school) found.push(school);
  }
  return sortSchoolsByLevel(found);
}
