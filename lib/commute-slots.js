/**
 * Time-slot generation for commute sampling (timezone / DST aware via Intl).
 */

const DEFAULT_TIMEZONE = "America/Chicago";
const DEFAULT_INTERVAL_MINUTES = 30;

const DEFAULT_WINDOWS = Object.freeze([
  Object.freeze({
    id: "morning",
    label: "Morning",
    start: "06:30",
    end: "09:30",
    direction: "to_work",
  }),
  Object.freeze({
    id: "afternoon",
    label: "Afternoon",
    start: "15:00",
    end: "18:00",
    direction: "to_home",
  }),
]);

const DIRECTIONS = Object.freeze(["to_work", "to_home"]);

function parseHHMM(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function formatHHMM(totalMinutes) {
  const mins = ((Number(totalMinutes) % (24 * 60)) + 24 * 60) % (24 * 60);
  const hour = Math.floor(mins / 60);
  const minute = mins % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function normalizeIntervalMinutes(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_INTERVAL_MINUTES;
  return Math.min(120, Math.max(1, n));
}

function slotsInWindow(start, end, intervalMinutes = DEFAULT_INTERVAL_MINUTES) {
  const startMins = parseHHMM(start);
  const endMins = parseHHMM(end);
  const step = normalizeIntervalMinutes(intervalMinutes);
  if (startMins == null || endMins == null || endMins < startMins) return [];
  const slots = [];
  for (let t = startMins; t <= endMins; t += step) {
    slots.push(formatHHMM(t));
  }
  return slots;
}

function normalizeDirection(value, fallback = "to_work") {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "to_work" || raw === "house_to_work" || raw === "to-work") return "to_work";
  if (raw === "to_home" || raw === "work_to_house" || raw === "to-home" || raw === "to_house") {
    return "to_home";
  }
  return fallback;
}

function normalizeWindow(raw, index = 0) {
  const src = raw && typeof raw === "object" ? raw : {};
  const defaults = DEFAULT_WINDOWS[index] || DEFAULT_WINDOWS[0];
  const start = parseHHMM(src.start) != null ? formatHHMM(parseHHMM(src.start)) : defaults.start;
  const end = parseHHMM(src.end) != null ? formatHHMM(parseHHMM(src.end)) : defaults.end;
  const id = String(src.id || defaults.id || `window-${index + 1}`)
    .trim()
    .slice(0, 64) || `window-${index + 1}`;
  const label =
    String(src.label || defaults.label || id)
      .trim()
      .slice(0, 80) || id;
  const fallbackDirection = defaults.direction || (index === 0 ? "to_work" : "to_home");
  return {
    id,
    label,
    start,
    end,
    direction: normalizeDirection(src.direction, fallbackDirection),
  };
}

function normalizeWindows(windows) {
  if (!Array.isArray(windows) || windows.length === 0) {
    return DEFAULT_WINDOWS.map((w) => ({ ...w }));
  }
  return windows.map((item, index) => normalizeWindow(item, index));
}

function allSlotsForSettings(settings = {}) {
  const interval = normalizeIntervalMinutes(settings.intervalMinutes);
  const windows = normalizeWindows(settings.windows);
  const slots = [];
  const seen = new Set();
  for (const window of windows) {
    for (const slot of slotsInWindow(window.start, window.end, interval)) {
      if (seen.has(slot)) continue;
      seen.add(slot);
      slots.push({
        slot,
        windowId: window.id,
        windowLabel: window.label,
        direction: window.direction,
      });
    }
  }
  slots.sort((a, b) => parseHHMM(a.slot) - parseHHMM(b.slot));
  return slots;
}

function slotLookup(settings = {}) {
  const map = new Map();
  for (const entry of allSlotsForSettings(settings)) {
    map.set(entry.slot, entry);
  }
  return map;
}

/**
 * Parts of `date` in `timeZone` (DST-safe via Intl).
 * Returns { year, month, day, hour, minute, second, weekday, localDate, hhmm }.
 * weekday: 0=Sun … 6=Sat (JS convention).
 */
function getZonedParts(date = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const tz = String(timeZone || DEFAULT_TIMEZONE).trim() || DEFAULT_TIMEZONE;
  const d = date instanceof Date ? date : new Date(date);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = Object.create(null);
  for (const item of fmt.formatToParts(d)) {
    if (item.type !== "literal") parts[item.type] = item.value;
  }
  let hour = Number(parts.hour);
  // Some engines emit "24" for midnight under hourCycle h23.
  if (hour === 24) hour = 0;
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const weekday = weekdayMap[parts.weekday] ?? d.getUTCDay();
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  const localDate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const hhmm = formatHHMM(hour * 60 + minute);
  return {
    timeZone: tz,
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday,
    localDate,
    hhmm,
    isWeekend: weekday === 0 || weekday === 6,
  };
}

function isSamplingDay(parts, { includeWeekends = false } = {}) {
  if (!parts) return false;
  if (includeWeekends) return true;
  return !parts.isWeekend;
}

/**
 * If `now` falls on a configured slot minute in the settings timezone, return
 * that slot entry + local date. Otherwise null. Never backfills earlier slots.
 */
function currentSlot(settings = {}, now = new Date()) {
  const timeZone = String(settings.timezone || DEFAULT_TIMEZONE).trim() || DEFAULT_TIMEZONE;
  const parts = getZonedParts(now, timeZone);
  if (!isSamplingDay(parts, { includeWeekends: Boolean(settings.includeWeekends) })) {
    return null;
  }
  // Only fire at the exact slot minute (second can be anything in that minute).
  const entry = slotLookup(settings).get(parts.hhmm);
  if (!entry) return null;
  return {
    ...entry,
    localDate: parts.localDate,
    weekday: parts.weekday,
    timeZone,
    parts,
  };
}

module.exports = {
  DEFAULT_TIMEZONE,
  DEFAULT_INTERVAL_MINUTES,
  DEFAULT_WINDOWS,
  DIRECTIONS,
  parseHHMM,
  formatHHMM,
  normalizeIntervalMinutes,
  slotsInWindow,
  normalizeDirection,
  normalizeWindow,
  normalizeWindows,
  allSlotsForSettings,
  slotLookup,
  getZonedParts,
  isSamplingDay,
  currentSlot,
};
