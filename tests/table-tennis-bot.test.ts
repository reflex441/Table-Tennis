import { describe, expect, it } from "vitest";
import { BOT_RULE, botHoldsAt, botLabel, botPlay, clearFavourite, isCold, limitText, notBotReason, withForm } from "@/lib/tt/bot";
import type { H2HMatch } from "@/lib/tt/h2h";
import { statsLine } from "@/lib/alarms/notification-content";

/** Meetings with these total points (newest first); the set scores only need to add up. */
const meetings = (totals: number[]): H2HMatch[] =>
  totals.map((t, i) => ({ id: i + 1, time: new Date(Date.UTC(2026, 10, 30 - i)).toISOString(), league: "TT ELITE", aSets: 3, bSets: 0, aPoints: [11, 11, t - 22], bPoints: [0, 0, 0] }));
const repeat = (total: number, n: number) => Array.from({ length: n }, () => total);
const form = (won: number, lost: number) => ({ played: won + lost, won, lost });

describe("bot plays", () => {
  it("an over with 25+ meetings and 70%+ at 74.5", () => {
    // 22 of 30 over (73%): 1U, and the over holds 70%+ up to 79.5 (all the overs were 80).
    const play = botPlay(meetings([...repeat(80, 22), ...repeat(70, 8)]));
    expect(play).toEqual({ pick: "OVER", line: 74.5, units: 1, rate: 73, meetings: 30, limit: 79.5, formCut: null });
    expect(botLabel(play!)).toBe("1U O74.5");
    expect(limitText("OVER", 79.5)).toBe("up to 79.5");
  });

  it("stakes 1.5U on an over at 75%+", () => {
    expect(botPlay(meetings([...repeat(80, 23), ...repeat(70, 7)]))).toMatchObject({ units: 1.5, rate: 77 });
  });

  it("an over holds up to the last line still at 70%+; past it, it's no longer a bot play", () => {
    // 74.5 and 75.5: 22/30 (73%); 76.5 and 77.5: 21/30 (70%); 78.5: 0%.
    const play = botPlay(meetings([...repeat(78, 21), 76, ...repeat(70, 8)]));
    expect(play?.limit).toBe(77.5);
    expect(botHoldsAt(play, 77.5)).toBe(true);
    expect(botHoldsAt(play, 72.5)).toBe(true);
    expect(botHoldsAt(play, 78.5)).toBe(false);
    expect(botHoldsAt(null, 74.5)).toBe(false);
  });

  it("an under the other way round, at 1U at most, down to the lowest line still 70%+ under", () => {
    // 23 of 30 under (77%), but unders stay 1U. Under 74.5 down to 70.5 (the unders were 70).
    const play = botPlay(meetings([...repeat(70, 23), ...repeat(80, 7)]));
    expect(play).toEqual({ pick: "UNDER", line: 74.5, units: BOT_RULE.underMaxUnits, rate: 77, meetings: 30, limit: 70.5, formCut: null });
    expect(botLabel(play!)).toBe("1U U74.5");
    expect(limitText("UNDER", 70.5)).toBe("down to 70.5");
    expect(botHoldsAt(play, 70.5)).toBe(true);
    expect(botHoldsAt(play, 78.5)).toBe(true);
    expect(botHoldsAt(play, 69.5)).toBe(false);
  });

  it("says why a match isn't one: too few meetings, or neither side strong enough", () => {
    expect(botPlay(meetings(repeat(80, BOT_RULE.minMeetings - 1)))).toBeNull();
    expect(notBotReason(meetings(repeat(80, 24)))).toEqual({ kind: "few", meetings: 24 });
    // 20 of 30 over (67%).
    const low = meetings([...repeat(80, 20), ...repeat(70, 10)]);
    expect(botPlay(low)).toBeNull();
    expect(notBotReason(low)).toEqual({ kind: "rate", pick: "OVER", rate: 67, meetings: 30 });
    expect(notBotReason(meetings([...repeat(70, 19), ...repeat(80, 11)]))).toEqual({ kind: "rate", pick: "UNDER", rate: 63, meetings: 30 });
    expect(notBotReason([])).toEqual({ kind: "none" });
  });

  it("meetings without set points don't count", () => {
    const noPoints = meetings(repeat(80, 30)).map((m, i) => (i < 6 ? { ...m, aPoints: [], bPoints: [] } : m));
    expect(botPlay(noPoints)).toBeNull();
    expect(notBotReason(noPoints)).toEqual({ kind: "few", meetings: 24 });
  });
});

describe("today's form", () => {
  it("cold: 2+ games today and more lost than won", () => {
    expect(isCold(form(0, 2))).toBe(true);
    expect(isCold(form(1, 2))).toBe(true);
    expect(isCold(form(0, 1))).toBe(false);
    expect(isCold(form(1, 1))).toBe(false);
  });

  it("the clear favourite: odds of 1.50 or shorter, else 70%+ of 10+ H2H wins", () => {
    expect(clearFavourite({ homeOdds: 1.4, awayOdds: 2.9 }, 0, 0)).toBe("home");
    expect(clearFavourite({ homeOdds: 2.9, awayOdds: 1.5 }, 0, 0)).toBe("away");
    expect(clearFavourite({ homeOdds: 1.7, awayOdds: 2.1 }, 30, 2)).toBeNull();
    expect(clearFavourite({ homeOdds: null, awayOdds: null }, 8, 2)).toBe("home");
    expect(clearFavourite({ homeOdds: null, awayOdds: null }, 6, 3)).toBeNull();
  });

  it("half stake on an under when the clear favourite is cold today; overs and others unchanged", () => {
    const under = botPlay(meetings([...repeat(70, 23), ...repeat(80, 7)]));
    const over = botPlay(meetings([...repeat(80, 23), ...repeat(70, 7)]));
    const cold = { home: form(0, 2), away: form(3, 0) };
    expect(withForm(under, "home", cold)).toMatchObject({ units: 0.5, formCut: "home" });
    expect(withForm(under, "away", cold)).toBe(under);
    expect(withForm(under, null, cold)).toBe(under);
    expect(withForm(over, "home", cold)).toBe(over);
    expect(withForm(null, "home", cold)).toBeNull();
  });
});

describe("bot plays in alarms", () => {
  it("the notification says how far it holds", () => {
    expect(statsLine({ selection: "OVER", pointsLine: 74.5, ouStats: "22/8", ouHitRate: 73, edge: null, lineLimit: 77.5 })).toBe("OVER 74.5 (bot play up to 77.5) | O/U 22/8 - 73%");
    expect(statsLine({ selection: "UNDER", pointsLine: 74.5, ouStats: "7/23", ouHitRate: 23, edge: null, lineLimit: 72.5 })).toBe("UNDER 74.5 (bot play down to 72.5) | O/U 7/23 - 23%");
    expect(statsLine({ selection: "OVER", pointsLine: 74.5, ouStats: null, ouHitRate: null, edge: null })).toBe("OVER 74.5");
  });
});
