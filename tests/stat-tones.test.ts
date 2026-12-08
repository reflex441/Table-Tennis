import { describe, expect, it } from "vitest";
import { firstSetTone, h2hTone, ouTone, overtimeTone, splitTone, sweepTone } from "@/lib/tt/stat-tones";

describe("Matchups colours", () => {
  it("O/U: green at 55%+, red at 45% or less, grey around 50%", () => {
    expect([0, 33, 45, 46, 49, 50, 54, 55, 72].map(ouTone)).toEqual(["bad", "bad", "bad", "even", "even", "even", "even", "good", "good"]);
    expect(ouTone(null)).toBe("plain");
  });
  it("the rest are plain unless they stand out", () => {
    expect([0, 1, 4, 5, 230].map(h2hTone)).toEqual(["plain", "note", "note", "plain", "plain"]);
    expect([100, 40, 33, 31, null].map(sweepTone)).toEqual(["good", "good", "plain", "plain", "plain"]);
    expect([44, 33, 32, 0].map(splitTone)).toEqual(["note", "note", "plain", "plain"]);
    expect([53, 50, 49, 0].map(firstSetTone)).toEqual(["note", "note", "plain", "plain"]);
    expect([1, 1.2, 0.6, null].map(overtimeTone)).toEqual(["note", "note", "plain", "plain"]);
  });
});
