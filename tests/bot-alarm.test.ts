import { describe, expect, it } from "vitest";
import { allBotPlayAlarms } from "@/lib/tt/bot-alarm";
import { createMatchesSchema } from "@/lib/validation/match";
import type { TtMatch } from "@/lib/tt/queries";

const settings = { timezone: "Australia/Sydney", defaultReminderMinutes: 3, useAverageOdds: true, averageOdds: 1.85 };
const now = new Date("2026-12-04T10:00:00Z");

function game(id: number, over: Partial<TtMatch>): TtMatch {
  return {
    id,
    time: "2026-12-04T10:30:00.000Z",
    league: "TT CUP",
    status: 0,
    home: { id: id * 10, name: `Home${id} A.` },
    away: { id: id * 10 + 1, name: `Away${id} B.` },
    odds: { totalLine: null, overOdds: null, underOdds: null },
    line: 74.5,
    summary: { over: { n: 15, of: 20, pct: 75 } },
    edge: null,
    bot: null,
    sweep: null,
    ...over,
  } as unknown as TtMatch;
}

const bot = { pick: "OVER", line: 74.5, units: 1, limit: 77.5 } as TtMatch["bot"];
const sweep = { player: "away", rate: 45, recentRate: 50, lastRate: 40, units: 1, meetings: 25, kind: "record" } as TtMatch["sweep"];

describe("allBotPlayAlarms", () => {
  it("makes one alarm per upcoming bot play, skipping started, past and plain games", () => {
    const plays = allBotPlayAlarms(
      [
        game(1, { bot }),
        game(2, { sweep }),
        game(3, { bot, sweep }),
        game(4, {}),
        game(5, { bot, status: 1 }),
        game(6, { bot, time: "2026-12-04T09:59:00.000Z" }),
      ],
      settings,
      now,
    );
    expect(plays.map((p) => p.match.id)).toEqual([1, 2, 3]);

    const [o, s, both] = plays.map((p) => p.payload);
    expect(plays[0].label).toBe("1U O74.5");
    expect(o).toMatchObject({ playType: "BOT", selection: "OVER", pointsLine: 74.5, ouStats: "15/5", ouHitRate: 75, stakeUnits: 1, lineLimit: 77.5, odds: 1.85, reminderMinutes: 3, notes: null });
    expect(s).toMatchObject({ playType: "PERSONAL", selection: "SWEEP", stakeUnits: 1, notes: "Sweep bot play: Away2 B. 3-0" });
    expect(both).toMatchObject({ selection: "OVER", notes: "Also a sweep bot play: Away3 B. 3-0 (1U)." });

    // What the button sends is a valid create request.
    expect(createMatchesSchema.safeParse({ matches: plays.map((p) => p.payload) }).success).toBe(true);
  });

  it("a hot streak sweep is 1U too, labelled streak in the alarm and its note", () => {
    const streak = { ...sweep!, rate: 20, recentRate: 60, lastRate: 60, kind: "streak" } as TtMatch["sweep"];
    const [alone, both] = allBotPlayAlarms([game(1, { sweep: streak }), game(2, { bot, sweep: streak })], settings, now);
    expect(alone.label).toBe("1U SWEEP (streak)");
    expect(alone.payload).toMatchObject({ selection: "SWEEP", stakeUnits: 1, notes: "Sweep bot play (streak): Away1 B. 3-0" });
    expect(both.payload).toMatchObject({ selection: "OVER", notes: "Also a sweep bot play (streak): Away2 B. 3-0 (1U)." });
  });

  it("uses the book's odds only when its line is the bot's", () => {
    const at = allBotPlayAlarms([game(1, { bot, odds: { totalLine: 74.5, overOdds: 1.9, underOdds: 1.9 } as TtMatch["odds"] })], settings, now);
    const off = allBotPlayAlarms([game(1, { bot, odds: { totalLine: 76.5, overOdds: 2.1, underOdds: 1.7 } as TtMatch["odds"] })], { ...settings, useAverageOdds: false }, now);
    expect(at[0].payload.odds).toBe(1.9);
    expect(off[0].payload.odds).toBeNull();
  });
});
