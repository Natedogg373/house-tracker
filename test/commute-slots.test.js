const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  slotsInWindow,
  allSlotsForSettings,
  getZonedParts,
  currentSlot,
  isSamplingDay,
  DEFAULT_WINDOWS,
} = require("../lib/commute-slots");

describe("commute slots", () => {
  it("generates inclusive 30-minute slots for morning and afternoon defaults", () => {
    assert.deepEqual(slotsInWindow("06:30", "09:30", 30), [
      "06:30",
      "07:00",
      "07:30",
      "08:00",
      "08:30",
      "09:00",
      "09:30",
    ]);
    assert.deepEqual(slotsInWindow("15:00", "18:00", 30), [
      "15:00",
      "15:30",
      "16:00",
      "16:30",
      "17:00",
      "17:30",
      "18:00",
    ]);
  });

  it("attaches direction per window from settings", () => {
    const slots = allSlotsForSettings({
      intervalMinutes: 30,
      windows: DEFAULT_WINDOWS.map((w) => ({ ...w })),
    });
    assert.equal(slots.find((s) => s.slot === "07:00").direction, "to_work");
    assert.equal(slots.find((s) => s.slot === "16:00").direction, "to_home");
  });

  it("reads America/Chicago parts across CST and CDT (DST-safe)", () => {
    // 2026-01-15 14:00 UTC = 08:00 CST (UTC-6)
    const winter = getZonedParts(new Date("2026-01-15T14:00:00.000Z"), "America/Chicago");
    assert.equal(winter.localDate, "2026-01-15");
    assert.equal(winter.hhmm, "08:00");
    assert.equal(winter.weekday, 4); // Thursday

    // 2026-07-15 13:00 UTC = 08:00 CDT (UTC-5)
    const summer = getZonedParts(new Date("2026-07-15T13:00:00.000Z"), "America/Chicago");
    assert.equal(summer.localDate, "2026-07-15");
    assert.equal(summer.hhmm, "08:00");
    assert.equal(summer.isWeekend, false);
  });

  it("skips weekends unless includeWeekends is on", () => {
    // 2026-01-17 is Saturday
    const saturday = getZonedParts(new Date("2026-01-17T14:00:00.000Z"), "America/Chicago");
    assert.equal(saturday.isWeekend, true);
    assert.equal(isSamplingDay(saturday, { includeWeekends: false }), false);
    assert.equal(isSamplingDay(saturday, { includeWeekends: true }), true);
  });

  it("currentSlot only matches exact configured minutes and does not invent earlier slots", () => {
    const settings = {
      timezone: "America/Chicago",
      intervalMinutes: 30,
      includeWeekends: false,
      windows: DEFAULT_WINDOWS.map((w) => ({ ...w })),
    };
    // 07:00 CST on a weekday
    const hit = currentSlot(settings, new Date("2026-01-15T13:00:20.000Z"));
    assert.ok(hit);
    assert.equal(hit.slot, "07:00");
    assert.equal(hit.direction, "to_work");
    assert.equal(hit.localDate, "2026-01-15");

    // 07:15 is not a slot — no backfill of 07:00
    const miss = currentSlot(settings, new Date("2026-01-15T13:15:00.000Z"));
    assert.equal(miss, null);

    // Weekend morning slot ignored
    const weekend = currentSlot(settings, new Date("2026-01-17T13:00:00.000Z"));
    assert.equal(weekend, null);
  });
});
