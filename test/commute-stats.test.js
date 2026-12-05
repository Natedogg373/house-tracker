const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  medianSorted,
  percentileSorted,
  summarizeDurations,
  groupStats,
  secondsToMinutes,
} = require("../lib/commute-stats");

describe("commute stats", () => {
  it("computes median for odd and even lengths", () => {
    assert.equal(medianSorted([1, 2, 3]), 2);
    assert.equal(medianSorted([1, 2, 3, 4]), 2.5);
  });

  it("computes p90 via nearest-rank", () => {
    const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    assert.equal(percentileSorted(values, 90), 90);
  });

  it("summarizes sample durations in minutes", () => {
    const samples = [
      { durationSeconds: 600 },
      { durationSeconds: 900 },
      { durationSeconds: 1200 },
      { durationSeconds: 1500 },
      { error: "x", durationSeconds: 9999 }, // ignored by caller usually; summarize keeps it unless filtered
    ];
    const ok = samples.filter((s) => !s.error);
    const summary = summarizeDurations(ok, { asMinutes: true, decimals: 1 });
    assert.equal(summary.count, 4);
    assert.equal(summary.min, 10);
    assert.equal(summary.max, 25);
    assert.equal(summary.median, 17.5);
    assert.equal(summary.average, 17.5);
    assert.ok(summary.p90 >= 20);
  });

  it("groups by slot", () => {
    const samples = [
      { slot: "07:00", direction: "to_work", durationSeconds: 600 },
      { slot: "07:00", direction: "to_work", durationSeconds: 720 },
      { slot: "16:00", direction: "to_home", durationSeconds: 900 },
    ];
    const rows = groupStats(samples, ["slot"]);
    assert.equal(rows.length, 2);
    const morning = rows.find((r) => r.slot === "07:00");
    assert.equal(morning.count, 2);
    assert.equal(morning.median, secondsToMinutes(660));
  });

  it("groups by slot and location for multi-work comparison", () => {
    const samples = [
      { slot: "07:00", direction: "to_work", locationId: "hq", durationSeconds: 600 },
      { slot: "07:00", direction: "to_work", locationId: "hq", durationSeconds: 720 },
      { slot: "07:00", direction: "to_work", locationId: "lab", durationSeconds: 900 },
    ];
    const rows = groupStats(samples, ["slot", "locationId"]);
    assert.equal(rows.length, 2);
    const hq = rows.find((r) => r.locationId === "hq");
    const lab = rows.find((r) => r.locationId === "lab");
    assert.equal(hq.count, 2);
    assert.equal(lab.count, 1);
    assert.equal(lab.median, 15);
  });
});
