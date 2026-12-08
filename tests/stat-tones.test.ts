import { describe, expect, it } from "vitest";
import { firstSetTone, fiveSetTone, h2hTone, ouTone, overtimeTone, splitTone, sweepTone } from "@/lib/tt/stat-tones";

// Each case is a number from the reference screenshots and the colour it had there.
describe("Matchups colours", () => {
  it("O/U: green at 60%+, red under 40%, grey between", () => {
    expect([0, 25, 33, 39, 40, 48, 50, 54, 57, 59, 60, 61].map(ouTone)).toEqual(["bad", "bad", "bad", "bad", "even", "even", "even", "even", "even", "even", "good", "good"]);
    expect(ouTone(null)).toBe("plain");
  });
  it("H2H always tan; first set over 18.5 tan at 50%+", () => {
    expect([1, 4, 9, 57, 173, 230].map(h2hTone)).toEqual(Array(6).fill("tan"));
    expect([100, 69, 53, 50, 46, 41, 33, 25].map(firstSetTone)).toEqual(["tan", "tan", "tan", "tan", "plain", "plain", "plain", "plain"]);
  });
  it("split, sets past 11, 5 sets and sweeps", () => {
    expect([58, 42, 36, 33, 0].map(splitTone)).toEqual(["note", "note", "note", "note", "plain"]);
    expect([33, 24, 21, 20, 19, 18, 12, 0].map(overtimeTone)).toEqual(["note", "note", "note", "note", "plain", "plain", "plain", "plain"]);
    expect([56, 50, 41, 39, 36, 35, 32, 31, 18].map(fiveSetTone)).toEqual(["good", "good", "note", "note", "note", "note", "plain", "plain", "plain"]);
    expect([100, 60, 50, 45, 42, 38, 11, null].map(sweepTone)).toEqual(["good", "good", "note", "note", "plain", "plain", "plain", "plain"]);
  });
});
