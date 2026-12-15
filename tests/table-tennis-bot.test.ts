import { describe, expect, it } from "vitest";
import { BOT_RULE, botHoldsAt, checkSide, pools, unitsAt, botLabel, botPlay, clearFavourite, closestSide, limitText, sweepLabel, sweepPlay, sweepSides, sweepWhy, todayH2H, withToday } from "@/lib/tt/bot";
import type { H2HMatch } from "@/lib/tt/h2h";
import { statsLine } from "@/lib/alarms/notification-content";

const AT = new Date("2026-12-01T12:00:00Z");
const daysAgo = (d: number) => new Date(AT.getTime() - d * 86_400_000).toISOString();
let id = 0;
const meeting = (d: number, aSets: number, bSets: number, aPoints: number[], bPoints: number[]): H2HMatch => ({ id: ++id, time: daysAgo(d), league: "TT ELITE", aSets, bSets, aPoints, bPoints });
/** Over-type: 3-1, the first two sets split, first set 20 points, 80 in all. */
const overish = (d: number) => meeting(d, 3, 1, [11, 9, 11, 11], [9, 11, 9, 9]);
/** Under-type: a 3-0 sweep, first set 15 points, 48 in all. */
const underish = (d: number) => meeting(d, 3, 0, [11, 11, 11], [4, 5, 6]);
/** 70 points, no sweep, no split, first set 16. */
const plain = (d: number) => meeting(d, 3, 1, [11, 11, 9, 11], [5, 6, 11, 6]);
/** 90 points but a 3-0 sweep without a split (first set 30). */
const longSweep = (d: number) => meeting(d, 3, 0, [16, 16, 16], [14, 14, 14]);
/** `n` meetings, one a day back from yesterday: `pick(i)` decides each (newest first). */
const series = (n: number, pick: (i: number) => (d: number) => H2HMatch, fromDay = 1) => Array.from({ length: n }, (_, i) => pick(i)(fromDay + i));

describe("bot plays", () => {
  it("a strong over: 80% in every window, split and O18.5 agree, 30 meetings (-2): score 84, 1U, up to 79.5", () => {
    // Every 5th meeting is a 48-point sweep: 80% over everywhere, sweep 20% (neither), split 80% (+3), O18.5 80% (+3).
    const play = botPlay(series(30, (i) => (i % 5 === 4 ? underish : overish)), AT);
    expect(play).toMatchObject({ pick: "OVER", line: 74.5, units: 1, score: 84, meetings: 30, limit: 79.5, formCut: null });
    expect(play!.check.support.map((s) => [s.stat, s.value, s.points])).toEqual([
      ["sweep", 20, 0],
      ["split", 80, 3],
      ["firstSetOver", 80, 3],
    ]);
    expect(botLabel(play!)).toBe("1U O74.5");
    expect(limitText("OVER", 79.5)).toBe("up to 79.5");
    expect(botHoldsAt(play, 79.5)).toBe(true);
    expect(botHoldsAt(play, 72.5)).toBe(true);
    expect(botHoldsAt(play, 80.5)).toBe(false);
  });

  it("unders score the other way round but aren't bot plays (they lost money after 9 November)", () => {
    const ms = series(30, (i) => (i % 5 === 4 ? overish : underish));
    expect(BOT_RULE.unders).toBe(false);
    expect(botPlay(ms, AT)).toBeNull();
    // A high sweep rate, low split and O18.5 all agree: 80 + 9 - 2 = 87, but not a bot play.
    expect(closestSide(ms, AT)).toMatchObject({ pick: "UNDER", score: 87, ok: false });
    // When they're on, an under holds down to its limit.
    const over = botPlay(series(30, (i) => (i % 5 === 4 ? underish : overish)), AT)!;
    const under = { ...over, pick: "UNDER" as const, limit: 70.5 };
    expect(limitText("UNDER", 70.5)).toBe("down to 70.5");
    expect(botHoldsAt(under, 72.5)).toBe(true);
    expect(botHoldsAt(under, 69.5)).toBe(false);
  });

  it("sweep, split and O18.5 make or break the same O/U record", () => {
    // 70% over in every window but the last 5 (100%): 71.5. Splits, no sweeps, a high O18.5: +9; 30 meetings: -2 -> 79.
    const good = botPlay(series(30, (i) => (i % 10 < 7 ? overish : plain)), AT);
    expect(good).toMatchObject({ pick: "OVER", score: 79, units: 1 });
    // The overs were long sweeps without a split: sweep 70% (-3), split 0% (-3), O18.5 70% (+3), 30 meetings (-2) -> 67: not a bot play.
    const bad = series(30, (i) => (i % 10 < 7 ? longSweep : plain));
    expect(botPlay(bad, AT)).toBeNull();
    expect(closestSide(bad, AT)).toMatchObject({ pick: "OVER", score: 67, ok: false });
  });

  it("the past year counts most, but older meetings still count", () => {
    // 20 over-type meetings this year after 40 plain ones over a year ago.
    const recent = [...series(20, () => overish), ...series(40, () => plain, 400)];
    const play = botPlay(recent, AT);
    // Past year 100% (x30), all 33% (x28), last 50 40% (x15), last 20/10/5 and 6 months 100%: 72.2, +9, 60 meetings +2 -> 83.
    expect(play).toMatchObject({ pick: "OVER", score: 83 });
    expect(play!.check.parts.find((p) => p.part === "all")).toMatchObject({ n: 60, rate: 33, weight: 28 });
  });

  it("needs 20+ meetings in all, and the more there are, the more confident", () => {
    const few = series(19, () => overish);
    expect(botPlay(few, AT)).toBeNull();
    expect(closestSide(few, AT)).toMatchObject({ pick: "OVER", meetings: 19, yearMeetings: 19, ok: false });
    // The same 100% record: 20 meetings -4, 30 -2, 50 0, 80 +2, 120 +4.
    const points = [20, 30, 50, 80, 120].map((n) => closestSide(series(n, () => overish, 1), AT)!.meetingPoints);
    expect(points).toEqual([-4, -2, 0, 2, 4]);
    expect(botPlay(series(20, () => overish), AT)).toMatchObject({ pick: "OVER" });
  });

  it("needs 15+ meetings in the past year, however good the older ones", () => {
    const old = [...series(10, () => overish), ...series(50, () => overish, 400)];
    expect(botPlay(old, AT)).toBeNull();
    expect(closestSide(old, AT)).toMatchObject({ pick: "OVER", yearMeetings: 10, ok: false });
    expect(closestSide([], AT)).toBeNull();
  });

  it("only meetings before the match count, and only ones with every set's points", () => {
    const later = series(30, () => overish).map((m) => ({ ...m, time: new Date(AT.getTime() + 3_600_000).toISOString() }));
    expect(botPlay(later, AT)).toBeNull();
    const noPoints = series(30, () => overish).map((m) => ({ ...m, aPoints: [], bPoints: [] }));
    expect(botPlay(noPoints, AT)).toBeNull();
  });
});

describe("stake at the bookmaker's line", () => {
  it("a flat 1U wherever it still holds (higher scores didn't win more)", () => {
    // In every 10: seven 82-point meetings, one of 80, two 48-point sweeps. Over 74.5: score 84; over 80.5: 76 (still 74+).
    const ms = series(30, (i) => (i % 10 < 7 ? (d: number) => meeting(d, 3, 1, [11, 9, 11, 13], [9, 11, 9, 9]) : i % 10 === 7 ? overish : underish));
    const play = botPlay(ms, AT)!;
    const p = pools(ms, AT);
    expect(unitsAt(play, checkSide(p, "OVER", 74.5))).toBe(1);
    const at80 = checkSide(p, "OVER", 80.5);
    expect(at80).toMatchObject({ ok: true, score: 76 });
    expect(unitsAt(play, at80)).toBe(1);
    expect(play.limit).toBe(81.5);
    expect(checkSide(p, "OVER", 82.5).ok).toBe(false);
  });
});

describe("sweep bot plays", () => {
  /** Home won 3-0. */
  const homeSweep = (d: number) => meeting(d, 3, 0, [11, 11, 11], [5, 6, 7]);
  /** Away won 3-0. */
  const awaySweep = (d: number) => meeting(d, 0, 3, [5, 6, 7], [11, 11, 11]);

  it("one player 3-0 in 40%+ of 20+ meetings and of the last 10: 1U on him", () => {
    // Home swept 2 in every 5 (40%), the rest went the distance.
    const ms = series(30, (i) => (i % 5 < 2 ? homeSweep : plain));
    expect(sweepPlay(ms, AT)).toEqual({ player: "home", rate: 40, recentRate: 40, lastRate: 40, units: 1, meetings: 30, kind: "record" });
  });

  it("the away player too", () => {
    expect(sweepPlay(series(25, (i) => (i % 2 === 0 ? awaySweep : plain)), AT)).toMatchObject({ player: "away", rate: 52 });
  });

  it("not when the recent games don't back it up", () => {
    // 50% overall, but none of the last 10 were 3-0.
    const faded = [...series(10, () => plain), ...series(20, () => homeSweep, 11)];
    expect(sweepSides(faded, AT).sides[0]).toEqual({ player: "home", rate: 67, recentRate: 0, lastRate: 0 });
    expect(sweepPlay(faded, AT)).toBeNull();
    expect(sweepPlay(series(30, (i) => (i % 3 === 0 ? homeSweep : plain)), AT)).toBeNull(); // 33%, 40% of the last 10
  });

  it("a hot streak: 3-0 in 50%+ of the last 10 and 40%+ of the last 5, whatever his record, 10+ meetings: 1U, labelled streak", () => {
    // 10% over 40 earlier meetings, then 6 of the last 10 (3 of the last 5).
    const hot = [...series(10, (i) => (i % 5 < 3 ? awaySweep : plain)), ...series(40, (i) => (i % 10 === 0 ? awaySweep : plain), 11)];
    const play = sweepPlay(hot, AT)!;
    expect(play).toEqual({ player: "away", rate: 20, recentRate: 60, lastRate: 60, units: 1, meetings: 50, kind: "streak" });
    expect(sweepLabel(play)).toBe("1U SWEEP (streak)");
    expect(sweepWhy(play, "Lubas P.")).toBe("Hot streak: Lubas P. won 3-0 in 60% of the last 10 meetings and 60% of the last 5 (20% of all 50)");
    // With fewer than 20 meetings only a streak can qualify; under 10, nothing does.
    expect(sweepPlay(series(19, () => homeSweep), AT)).toMatchObject({ kind: "streak", units: 1 });
    expect(sweepPlay(series(9, () => homeSweep), AT)).toBeNull();
  });

  it("not a streak once it has cooled off, or below 50% of the last 10", () => {
    // 5 of the last 10, but only 1 of the last 5.
    const cooled = series(30, (i) => (i < 5 ? (i === 0 ? homeSweep : plain) : i < 10 ? homeSweep : plain));
    expect(sweepSides(cooled, AT).sides[0]).toMatchObject({ recentRate: 60, lastRate: 20 });
    expect(sweepPlay(cooled, AT)).toBeNull();
    // 4 of the last 10 (3 of the last 5): not enough.
    expect(sweepPlay(series(30, (i) => (i < 3 || i === 7 ? homeSweep : plain)), AT)).toBeNull();
  });

  it("the record rule comes first when both hold", () => {
    expect(sweepPlay(series(30, (i) => (i % 2 === 0 ? homeSweep : plain)), AT)).toMatchObject({ kind: "record", rate: 50, recentRate: 50 });
    expect(sweepLabel({ units: 1, kind: "record" })).toBe("1U SWEEP");
  });
});

describe("today", () => {
  const sameDay = (hoursBefore: number, homeWon: boolean): H2HMatch => ({
    ...overish(0),
    time: new Date(AT.getTime() - hoursBefore * 3_600_000).toISOString(),
    aSets: homeWon ? 3 : 1,
    bSets: homeWon ? 1 : 3,
  });

  it("counts the pair's meetings earlier the same day (Prague time)", () => {
    expect(todayH2H([sameDay(2, false), sameDay(4, false), sameDay(6, true), overish(3)], AT)).toEqual({ played: 3, home: 1, away: 2 });
  });

  it("the clear favourite: odds of 1.50 or shorter, else 70%+ of 10+ H2H wins", () => {
    expect(clearFavourite({ homeOdds: 1.4, awayOdds: 2.9 }, 0, 0)).toBe("home");
    expect(clearFavourite({ homeOdds: 2.9, awayOdds: 1.5 }, 0, 0)).toBe("away");
    expect(clearFavourite({ homeOdds: 1.7, awayOdds: 2.1 }, 30, 2)).toBeNull();
    expect(clearFavourite({ homeOdds: null, awayOdds: null }, 8, 2)).toBe("home");
    expect(clearFavourite({ homeOdds: null, awayOdds: null }, 6, 3)).toBeNull();
  });

  it("an under (when unders are on) is half stake once the clear underdog has beaten the favourite 2+ times today", () => {
    const over = botPlay(series(30, (i) => (i % 5 === 4 ? underish : overish)), AT)!;
    const under = { ...over, pick: "UNDER" as const };
    expect(withToday(under, "home", { home: 0, away: 2 })).toMatchObject({ units: 0.5, formCut: "home", underdogWins: 2 });
    expect(withToday(under, "home", { home: 1, away: 1 })).toBe(under);
    expect(withToday(under, null, { home: 0, away: 3 })).toBe(under);
    expect(withToday(over, "home", { home: 0, away: 3 })).toBe(over);
    expect(withToday(null, "home", { home: 0, away: 3 })).toBeNull();
  });
});

describe("bot plays in alarms", () => {
  it("the notification says how far it holds", () => {
    expect(statsLine({ selection: "OVER", pointsLine: 74.5, ouStats: "22/8", ouHitRate: 73, edge: null, lineLimit: 77.5 })).toBe("OVER 74.5 (bot play up to 77.5) | O/U 22/8 - 73%");
    expect(statsLine({ selection: "UNDER", pointsLine: 74.5, ouStats: "7/23", ouHitRate: 23, edge: null, lineLimit: 72.5 })).toBe("UNDER 74.5 (bot play down to 72.5) | O/U 7/23 - 23%");
    expect(statsLine({ selection: "OVER", pointsLine: 74.5, ouStats: null, ouHitRate: null, edge: null })).toBe("OVER 74.5");
  });
});
