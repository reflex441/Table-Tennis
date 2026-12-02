import { describe, expect, it } from "vitest";
import { BOT_RULE, botHoldsAt, botLabel, botPlay, notBotReason } from "@/lib/tt/bot";
import type { H2HMatch } from "@/lib/tt/h2h";
import { statsLine } from "@/lib/alarms/notification-content";

/** Meetings with these total points (newest first); the set scores only need to add up. */
const meetings = (totals: number[]): H2HMatch[] =>
  totals.map((t, i) => ({ id: i + 1, time: new Date(Date.UTC(2026, 10, 30 - i)).toISOString(), league: "TT ELITE", aSets: 3, bSets: 0, aPoints: [11, 11, t - 22], bPoints: [0, 0, 0] }));
const repeat = (total: number, n: number) => Array.from({ length: n }, () => total);

describe("bot plays", () => {
  it("is a bot play with 25+ meetings and the over hitting 70%+ at 74.5", () => {
    // 22 of 30 over (73%): 1U, and the over holds 70%+ up to 79.5 (all the overs were 80).
    const play = botPlay(meetings([...repeat(80, 22), ...repeat(70, 8)]));
    expect(play).toEqual({ pick: "OVER", line: 74.5, units: 1, rate: 73, meetings: 30, upTo: 79.5 });
    expect(botLabel(play!)).toBe("1U O74.5");
  });

  it("stakes 1.5U at 75%+", () => {
    expect(botPlay(meetings([...repeat(80, 23), ...repeat(70, 7)]))).toMatchObject({ units: 1.5, rate: 77 });
  });

  it("holds up to the last line still at 70%+; past it, it's no longer a bot play", () => {
    // 74.5 and 75.5: 22/30 (73%); 76.5 and 77.5: 21/30 (70%); 78.5: 0%.
    const play = botPlay(meetings([...repeat(78, 21), 76, ...repeat(70, 8)]));
    expect(play?.upTo).toBe(77.5);
    expect(botHoldsAt(play, 77.5)).toBe(true);
    expect(botHoldsAt(play, 72.5)).toBe(true);
    expect(botHoldsAt(play, 78.5)).toBe(false);
    expect(botHoldsAt(null, 74.5)).toBe(false);
  });

  it("says why a match isn't one: too few meetings, or the over too low", () => {
    expect(botPlay(meetings(repeat(80, BOT_RULE.minMeetings - 1)))).toBeNull();
    expect(notBotReason(meetings(repeat(80, 24)))).toEqual({ kind: "few", meetings: 24 });
    // 20 of 30 over (67%).
    const low = meetings([...repeat(80, 20), ...repeat(70, 10)]);
    expect(botPlay(low)).toBeNull();
    expect(notBotReason(low)).toEqual({ kind: "rate", rate: 67, meetings: 30 });
    expect(notBotReason([])).toEqual({ kind: "none" });
  });

  it("only overs: a strong under is not a bot play", () => {
    expect(botPlay(meetings([...repeat(70, 25), ...repeat(80, 5)]))).toBeNull();
  });

  it("meetings without set points don't count", () => {
    const noPoints = meetings(repeat(80, 30)).map((m, i) => (i < 6 ? { ...m, aPoints: [], bPoints: [] } : m));
    expect(botPlay(noPoints)).toBeNull();
    expect(notBotReason(noPoints)).toEqual({ kind: "few", meetings: 24 });
  });

  it("the notification says how far the bot play holds", () => {
    expect(statsLine({ selection: "OVER", pointsLine: 74.5, ouStats: "22/8", ouHitRate: 73, edge: null, lineLimit: 77.5 })).toBe("OVER 74.5 (bot play up to 77.5) | O/U 22/8 - 73%");
    expect(statsLine({ selection: "OVER", pointsLine: 74.5, ouStats: null, ouHitRate: null, edge: null })).toBe("OVER 74.5");
  });
});
