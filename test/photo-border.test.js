const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  countPrereqStatuses,
  photoBorderFromCounts,
  photoBorderColor,
} = require("../lib/prerequisites");

describe("photoBorderFromCounts", () => {
  it("maps (0 red, 0 yellow) to green", () => {
    assert.equal(photoBorderFromCounts(0, 0), "green");
  });

  it("maps (0 red, 2 yellow) to green", () => {
    assert.equal(photoBorderFromCounts(0, 2), "green");
  });

  it("maps (0 red, 3 yellow) to yellow", () => {
    assert.equal(photoBorderFromCounts(0, 3), "yellow");
  });

  it("maps (1 red, 0 yellow) to yellow", () => {
    assert.equal(photoBorderFromCounts(1, 0), "yellow");
  });

  it("maps (1 red, 2 yellow) to yellow (single red caps at yellow)", () => {
    assert.equal(photoBorderFromCounts(1, 2), "yellow");
  });

  it("maps (2 red, 0 yellow) to red", () => {
    assert.equal(photoBorderFromCounts(2, 0), "red");
  });

  it("maps (2 red, 3 yellow) to red", () => {
    assert.equal(photoBorderFromCounts(2, 3), "red");
  });

  it("treats invalid counts as zero", () => {
    assert.equal(photoBorderFromCounts(null, undefined), "green");
    assert.equal(photoBorderFromCounts("2", "0"), "red");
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

  it("counts only green / yellow / red toward the border", () => {
    assert.deepEqual(
      countPrereqStatuses([
        { status: "green" },
        { status: "yellow" },
        { status: "red" },
        { status: "neutral" },
        { status: "off" },
      ]),
      { reds: 1, yellows: 1, greens: 1, scored: 3 }
    );
  });

  it("derives border color from scoreHouse-shaped results", () => {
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
      photoBorderColor([{ status: "red" }, { status: "red" }, { status: "yellow" }]),
      "red"
    );
  });
});
