/**
 * Aggregate commute sample durations (seconds → minutes for display).
 */

function toFiniteNumber(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sortedDurations(samples) {
  const values = [];
  for (const sample of samples || []) {
    const seconds =
      toFiniteNumber(sample?.durationSeconds) ??
      toFiniteNumber(sample?.duration_seconds) ??
      toFiniteNumber(sample?.duration);
    if (seconds == null || seconds < 0) continue;
    values.push(seconds);
  }
  values.sort((a, b) => a - b);
  return values;
}

function average(values) {
  if (!values.length) return null;
  const sum = values.reduce((acc, n) => acc + n, 0);
  return sum / values.length;
}

/** Median of a sorted numeric array. */
function medianSorted(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Nearest-rank percentile (inclusive). p in 0..100.
 * For p90 on n=10 → rank ceil(0.9*10)=9 → index 8.
 */
function percentileSorted(sorted, p) {
  if (!sorted.length) return null;
  const pct = Number(p);
  if (!Number.isFinite(pct)) return null;
  if (pct <= 0) return sorted[0];
  if (pct >= 100) return sorted[sorted.length - 1];
  const rank = Math.ceil((pct / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

function secondsToMinutes(seconds, { decimals = 1 } = {}) {
  const n = toFiniteNumber(seconds);
  if (n == null) return null;
  const mins = n / 60;
  if (decimals == null) return mins;
  const factor = 10 ** decimals;
  return Math.round(mins * factor) / factor;
}

function summarizeDurations(samples, { asMinutes = true, decimals = 1 } = {}) {
  const values = sortedDurations(samples);
  const count = values.length;
  if (!count) {
    return {
      count: 0,
      median: null,
      average: null,
      min: null,
      max: null,
      p90: null,
      unit: asMinutes ? "minutes" : "seconds",
    };
  }
  const convert = (seconds) => (asMinutes ? secondsToMinutes(seconds, { decimals }) : seconds);
  return {
    count,
    median: convert(medianSorted(values)),
    average: convert(average(values)),
    min: convert(values[0]),
    max: convert(values[values.length - 1]),
    p90: convert(percentileSorted(values, 90)),
    unit: asMinutes ? "minutes" : "seconds",
  };
}

function groupKey(parts) {
  return parts.filter((p) => p != null && p !== "").join("\0");
}

/**
 * Group samples and summarize. `groupBy` is an array of field names
 * (camelCase or snake_case), e.g. ["slot"], ["houseSlug","locationId"].
 */
function groupStats(samples, groupBy = ["slot"], options = {}) {
  const fields = Array.isArray(groupBy) ? groupBy : [groupBy];
  const buckets = new Map();

  for (const sample of samples || []) {
    if (!sample || typeof sample !== "object") continue;
    if (sample.error) continue;
    const duration =
      toFiniteNumber(sample.durationSeconds) ?? toFiniteNumber(sample.duration_seconds);
    if (duration == null) continue;

    const keyParts = fields.map((field) => {
      if (Object.prototype.hasOwnProperty.call(sample, field)) return sample[field];
      const snake = field.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
      if (Object.prototype.hasOwnProperty.call(sample, snake)) return sample[snake];
      return null;
    });
    const key = groupKey(keyParts);
    if (!buckets.has(key)) {
      const meta = {};
      fields.forEach((field, i) => {
        meta[field] = keyParts[i];
      });
      buckets.set(key, { meta, samples: [] });
    }
    buckets.get(key).samples.push(sample);
  }

  const rows = [];
  for (const bucket of buckets.values()) {
    rows.push({
      ...bucket.meta,
      ...summarizeDurations(bucket.samples, options),
    });
  }
  return rows;
}

module.exports = {
  toFiniteNumber,
  sortedDurations,
  average,
  medianSorted,
  percentileSorted,
  secondsToMinutes,
  summarizeDurations,
  groupStats,
};
