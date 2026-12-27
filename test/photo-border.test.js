const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  countPrereqStatuses,
  photoBorderFromCounts,
  photoBorderColor,
  scoreValue,
} = require("../lib/prerequisites");

describe("photoBorderFromCounts", () => {
  it("maps 0 fails to green", () => {
    assert.equal(photoBorderFromCounts(0), "green");
  });

  it("maps 1 fail to yellow", () => {
    assert.equal(photoBorderFromCounts(1), "yellow");
  });

  it("maps 3 fails to yellow", () => {
    assert.equal(photoBorderFromCounts(3), "yellow");
  });

  it("maps 4 fails to red", () => {
    assert.equal(photoBorderFromCounts(4), "red");
  });

  it("maps more than 4 fails to red", () => {
    assert.equal(photoBorderFromCounts(5), "red");
    assert.equal(photoBorderFromCounts(10), "red");
  });

  it("treats invalid counts as zero (green)", () => {
    assert.equal(photoBorderFromCounts(null), "green");
    assert.equal(photoBorderFromCounts(undefined), "green");
    assert.equal(photoBorderFromCounts("4"), "red");
    assert.equal(photoBorderFromCounts("1"), "yellow");
  });
});

describe("photoBorderColor / empty edge cases", () => {
  it("returns null when nothing is scored (no prereqs evaluated)", () => {
    assert.equal(photoBorderColor(null), null);
    assert.equal(photoBorderColor(undefined), null);
    assert.equal(photoBorderColor([]), null);
    assert.equal(photoBorderColor({ results: [] }), null);
    assert.equal(
      photoBorderColor({
        results: [
          { id: "a", status: "off" },
          { id: "b", status: "neutral" },
        ],
      }),
      null
    );
  });

  it("counts only green / red toward the border (legacy yellow counts as pass)", () => {
    assert.deepEqual(
      countPrereqStatuses([
        { status: "green" },
        { status: "yellow" },
        { status: "red" },
        { status: "neutral" },
        { status: "off" },
      ]),
      { reds: 1, yellows: 0, greens: 2, fails: 1, scored: 3 }
    );
  });

  it("derives border color from fail count on scoreHouse-shaped results", () => {
    assert.equal(
      photoBorderColor({
        results: [
          { status: "green" },
          { status: "green" },
          { status: "yellow" },
        ],
      }),
      "green"
    );
    assert.equal(
      photoBorderColor([{ status: "red" }, { status: "green" }]),
      "yellow"
    );
    assert.equal(
      photoBorderColor([
        { status: "red" },
        { status: "red" },
        { status: "red" },
      ]),
      "yellow"
    );
    assert.equal(
      photoBorderColor([
        { status: "red" },
        { status: "red" },
        { status: "red" },
        { status: "red" },
      ]),
      "red"
    );
  });
});

describe("detail box binary pass/fail aligns with fail counts", () => {
  it("scores within-tolerance values as green (pass), not yellow", () => {
    const base = { direction: "max", threshold: 100, tolerancePercent: 10, enabled: true };
    assert.equal(scoreValue(100, base), "green");
    assert.equal(scoreValue(110, base), "green");
    assert.equal(scoreValue(111, base), "red");
  });

  it("uses the same red = fail rule for border thresholds", () => {
    const results = [
      { status: "green" },
      { status: "green" },
      { status: "red" },
    ];
    const counts = countPrereqStatuses(results);
    assert.equal(counts.fails, 1);
    assert.equal(photoBorderFromCounts(counts.fails), "yellow");
    assert.equal(photoBorderColor(results), "yellow");
  });
});
