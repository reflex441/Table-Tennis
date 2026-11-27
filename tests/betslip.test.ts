import { describe, expect, it } from "vitest";
import { normalizeBetSlips, slipDate, slipResult, BET_SLIP_PROMPT } from "@/lib/gemini/betslip";
import { generateJsonFromImage } from "@/lib/gemini/extract";
import { pastBetSchema } from "@/lib/validation/match";
import { parseDayFirstDate } from "@/lib/format";
import { pickText } from "@/lib/selection";

describe("bet slips", () => {
  it("'Win' is won and 'No Return' is lost", () => {
    expect(slipResult("Win")).toBe("WON");
    expect(slipResult("WON $36.00")).toBe("WON");
    expect(slipResult("No Return")).toBe("LOST");
    expect(slipResult("no return")).toBe("LOST");
    expect(slipResult("Refund")).toBe("VOID");
    expect(slipResult(null)).toBe("PENDING");
    expect(slipResult("Open")).toBe("PENDING");
  });

  it("reads the bets from Gemini's reply", () => {
    const bets = normalizeBetSlips({
      bets: [
        { player1: "Blazej Warpas", player2: "Frantisek Krcil", competition: "TT Elite Series", selection: "over", pointsLine: 73.5, odds: "1.80", stake: "$20.00", resultText: "Win", dateText: "Fri 2 Oct", timeText: "4:55 PM" },
        { player1: "Kolek M.", player2: "Lamparski M.", competition: null, selection: "UNDER", pointsLine: 74.5, odds: 1.87, stake: 10, resultText: "No Return", dateText: null, timeText: null },
        { player1: null, player2: null },
      ],
    });
    expect(bets).toHaveLength(2);
    expect(bets[0]).toMatchObject({ selection: "OVER", odds: 1.8, stake: 20, result: "WON", resultText: "Win" });
    expect(bets[1]).toMatchObject({ selection: "UNDER", result: "LOST" });
    expect(() => normalizeBetSlips({ nothing: true })).toThrow();
  });

  it("'Match Betting' is the ML and a 'Correct Score' of 3-0 is the sweep", () => {
    const base = { player1: "Pawel Slosarczyk", player2: "Mateusz Sikon", competition: null, odds: 2, stake: 150, dateText: "Thursday 15 Oct", timeText: "8:50pm (AEDT)" };
    const bets = normalizeBetSlips({
      bets: [
        { ...base, selectionText: "Mateusz Sikon", marketText: "Match Betting", selection: null, pointsLine: null, resultText: "Win" },
        { ...base, selectionText: "Mateusz Sikon 3-0", marketText: "Correct Score", selection: null, pointsLine: 3, odds: 7, resultText: "No Return" },
        // Also without the market name, and whatever Gemini picked.
        { ...base, selectionText: "Pawel Slosarczyk 0-3", marketText: null, selection: "ML", pointsLine: null, resultText: "No Return" },
        { ...base, selectionText: "Mateusz Sikon 3-1", marketText: "Correct Score", selection: "SWEEP", pointsLine: null, resultText: "No Return" },
        { ...base, selectionText: "Mateusz Sikon", marketText: null, selection: "ML", pointsLine: 1.5, resultText: "Win" },
        // Handicaps still work as before.
        { ...base, selectionText: "Mateusz Sikon (-2.5)", marketText: "Handicap", selection: null, pointsLine: 2.5, resultText: "Win" },
      ],
    });
    expect(bets.map((b) => [b.selection, b.pointsLine])).toEqual([
      ["ML", null],
      ["SWEEP", null],
      ["SWEEP", null],
      [null, null],
      ["ML", null],
      ["SWEEP", null],
    ]);
    expect(bets[0]).toMatchObject({ player2: "Sikon M.", odds: 2, stake: 150, result: "WON" });
    expect(pickText("ML", null)).toBe("ML");
  });

  it("'Total Exact Sets' 3, a 3-0 correct score and a -2.5 set line are all the sweep", () => {
    const base = { player1: "Kacper Petas", player2: "Grzegorz Adamiak", competition: null, pointsLine: null, resultText: "Win", dateText: "Saturday 31 Oct", timeText: "6:30pm (AEDT)" };
    const bets = normalizeBetSlips({
      bets: [
        { ...base, selectionText: "3", marketText: "Total Exact Sets", selection: null, odds: 2.4, stake: 50 },
        { ...base, selectionText: "Kacper Petas 3-0", marketText: "Correct Score", selection: null, odds: 2.5, stake: 50 },
        { ...base, selectionText: "Kacper Petas (-2.5)", marketText: "Line -2.5", selection: "SET_SPREAD", pointsLine: -2.5, odds: 2.65, stake: 45.45 },
        // Other set totals aren't a pick; under 3.5 sets is the sweep.
        { ...base, selectionText: "4", marketText: "Total Exact Sets", selection: "SWEEP", odds: 3.2, stake: 10 },
        { ...base, selectionText: "Under 3.5", marketText: "Total Sets", selection: "UNDER", pointsLine: 3.5, odds: 2.3, stake: 10 },
      ],
    });
    expect(bets.map((b) => [b.selection, b.pointsLine])).toEqual([
      ["SWEEP", null],
      ["SWEEP", null],
      ["SWEEP", null],
      [null, null],
      ["SWEEP", null],
    ]);
  });

  it("over / under on one set is a set total, with that set's line", () => {
    const base = { player1: "Kacper Petas", player2: "Grzegorz Adamiak", competition: null, odds: 1.85, stake: 50, resultText: "Win", dateText: "Saturday 31 Oct", timeText: "6:30pm (AEDT)" };
    const bets = normalizeBetSlips({
      bets: [
        { ...base, selectionText: "Over 18.5", marketText: "1st Set Total Points", selection: "OVER", pointsLine: null },
        { ...base, selectionText: "Set 2 Under 19.5", marketText: null, selection: "UNDER", pointsLine: 19.5 },
        { ...base, selectionText: "Under 20.5", marketText: "Set 3 - Total Points", selection: "SET_UNDER", pointsLine: 20.5 },
        // The match's total and a set handicap stay as they were.
        { ...base, selectionText: "Over 74.5", marketText: "Total Points", selection: "OVER", pointsLine: 74.5 },
        { ...base, selectionText: "Kacper Petas (-1.5)", marketText: "Set Handicap", selection: null, pointsLine: -1.5 },
      ],
    });
    expect(bets.map((b) => [b.selection, b.pointsLine, b.selectionText])).toEqual([
      ["SET_OVER", 18.5, "1st Set Total Points Over 18.5"],
      ["SET_UNDER", 19.5, "Set 2 Under 19.5"],
      ["SET_UNDER", 20.5, "Set 3 - Total Points Under 20.5"],
      ["OVER", 74.5, "Over 74.5"],
      ["SET_SPREAD", -1.5, "Kacper Petas (-1.5)"],
    ]);
    expect(pickText("SET_OVER", 18.5)).toBe("SET OVER 18.5");
  });

  it("works out the date in your timezone", () => {
    const now = new Date("2026-10-03T02:00:00Z"); // 12:00 Sat 3 Oct in Sydney
    const tz = "Australia/Sydney";
    expect(slipDate("Fri 2 Oct", "4:55 PM", tz, now)?.toISOString()).toBe("2026-10-02T06:55:00.000Z");
    expect(slipDate("Friday 2nd October 2026", "16:55", tz, now)?.toISOString()).toBe("2026-10-02T06:55:00.000Z");
    expect(slipDate("02/10/2026", null, tz, now)?.toISOString()).toBe("2026-10-02T02:00:00.000Z"); // no time: midday
    expect(slipDate("28 Dec", "9:00 PM", tz, now)?.toISOString()).toBe("2025-12-28T10:00:00.000Z"); // last year, not the future
    // As on a Ladbrokes slip: "Wednesday 7 Oct 6:40am (AEDT)".
    const later = new Date("2026-10-07T03:00:00Z");
    expect(slipDate("Wednesday 7 Oct", "6:40am (AEDT)", tz, later)?.toISOString()).toBe("2026-10-06T19:40:00.000Z");
    expect(slipDate("Wednesday 7 Oct", "6:40am AEDT", tz, later)?.toISOString()).toBe("2026-10-06T19:40:00.000Z");
    expect(slipDate(null, "4:55 PM", tz, now)).toBeNull();
    expect(slipDate("gibberish", null, tz, now)).toBeNull();
  });

  it("says why Gemini couldn't be reached, and retries an empty reply", async () => {
    const run = (generateContent: () => Promise<unknown>) =>
      generateJsonFromImage({ apiKey: "", client: { models: { generateContent } } as never, model: "m", fallbackModel: "b", image: Buffer.from("x"), mimeType: "image/png", prompt: "p", schema: {}, sleep: async () => {} });
    const timeout = () => Promise.reject(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));
    await expect(run(timeout)).rejects.toThrow(/didn't answer in time/);
    const network = () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }));
    await expect(run(network)).rejects.toThrow(/Could not reach Gemini \(fetch failed: ECONNRESET\)/);
    let calls = 0;
    const emptyThenOk = async () => (++calls === 1 ? { text: "", candidates: [{ finishReason: "MAX_TOKENS" }] } : { text: '{"bets":[]}' });
    expect((await run(emptyThenOk)).raw).toEqual({ bets: [] });
    expect(calls).toBe(2);
  });

  it("sends the bet-slip prompt to Gemini", async () => {
    let prompt = "";
    const client = {
      models: {
        generateContent: async (req: { contents: { parts: { text?: string }[] }[] }) => {
          prompt = req.contents[0].parts.find((p) => p.text)?.text ?? "";
          return { text: JSON.stringify({ bets: [{ player1: "A", player2: "B", resultText: "No Return" }] }) };
        },
      },
    };
    const out = await generateJsonFromImage({ apiKey: "", client: client as never, model: "m", image: Buffer.from("x"), mimeType: "image/png", prompt: BET_SLIP_PROMPT, schema: {} });
    expect(prompt).toMatch(/No Return/);
    expect(normalizeBetSlips(out.raw)[0].result).toBe("LOST");
  });

  it("validates a past bet", () => {
    const base = { player1: "A", player2: "B", startsAt: "2026-10-02T06:55:00Z", timezone: "Australia/Sydney", playType: "BOT", stake: 1, result: "WON" };
    expect(pastBetSchema.parse({ ...base, odds: 1.8 })).toMatchObject({ odds: 1.8, selection: null, competition: null });
    expect(pastBetSchema.safeParse({ ...base, stake: 0 }).success).toBe(false);
    expect(pastBetSchema.safeParse({ ...base, result: "MAYBE" }).success).toBe(false);
  });

  it("dates are typed day first (DD/MM/YYYY)", () => {
    expect(parseDayFirstDate("07/10/2026")).toBe("2026-10-07");
    expect(parseDayFirstDate("7/10/2026")).toBe("2026-10-07");
    expect(parseDayFirstDate("7.10.26")).toBe("2026-10-07");
    expect(parseDayFirstDate(" 31-12-2026 ")).toBe("2026-12-31");
    expect(parseDayFirstDate("10/31/2026")).toBeNull(); // month-first: no month 31
    expect(parseDayFirstDate("31/02/2026")).toBeNull();
    expect(parseDayFirstDate("2026-10-07")).toBeNull();
    expect(parseDayFirstDate("")).toBeNull();
  });

  it("a player at -2.5 sets ('Dawid Kosmal (-2.5)', 'Line 2.5') is the sweep", () => {
    const slip = (b: Record<string, unknown>) =>
      normalizeBetSlips({ bets: [{ player1: "Dawid Kosmal", player2: "Daniel Kosiba", odds: 3.75, stake: 10, resultText: "No Return", ...b }] })[0];
    expect(slip({ selectionText: "Dawid Kosmal (-2.5)", selection: null, pointsLine: 2.5 })).toMatchObject({ selection: "SWEEP", pointsLine: null, odds: 3.75 });
    expect(slip({ selectionText: "Dawid Kosmal (\u22122.5)", selection: "UNDER", pointsLine: 2.5 })).toMatchObject({ selection: "SWEEP", pointsLine: null });
    expect(slip({ selectionText: null, selection: "SWEEP", pointsLine: 2.5 })).toMatchObject({ selection: "SWEEP", pointsLine: null });
    // Over/Under stay as they are.
    expect(slip({ selectionText: "Under 74.5", selection: "UNDER", pointsLine: 74.5 })).toMatchObject({ selection: "UNDER", pointsLine: 74.5 });
    // Other handicaps are spreads: up to 2.5 sets, bigger ones points.
    expect(slip({ selectionText: "Dawid Kosmal (+2.5)", selection: null, pointsLine: 2.5 })).toMatchObject({ selection: "SET_SPREAD", pointsLine: 2.5 });
    expect(slip({ selectionText: "Dawid Kosmal (-1.5)", selection: "SWEEP", pointsLine: 1.5 })).toMatchObject({ selection: "SET_SPREAD", pointsLine: -1.5 });
    expect(slip({ selectionText: "Dawid Kosmal (-4.5)", selection: null, pointsLine: 4.5 })).toMatchObject({ selection: "POINTS_SPREAD", pointsLine: -4.5 });
    expect(slip({ selectionText: "Kosmal D. +3.5", selection: "POINTS_SPREAD", pointsLine: 3.5 })).toMatchObject({ selection: "POINTS_SPREAD", pointsLine: 3.5 });
    expect(slip({ selectionText: null, selection: "POINTS_SPREAD", pointsLine: -5.5 })).toMatchObject({ selection: "POINTS_SPREAD", pointsLine: -5.5 });
    expect(slip({ selectionText: "Dawid Kosmal", selection: null, pointsLine: null })).toMatchObject({ selection: null });
    expect(BET_SLIP_PROMPT).toContain("(-2.5)");
  });

  it("names the picks, with a sign on spreads", () => {
    expect(pickText("OVER", 73.5)).toBe("OVER 73.5");
    expect(pickText("SWEEP", null)).toBe("SWEEP");
    expect(pickText("POINTS_SPREAD", -4.5)).toBe("POINTS SPREAD -4.5");
    expect(pickText("SET_SPREAD", 1.5)).toBe("SET SPREAD +1.5");
    expect(pastBetSchema.parse({ player1: "A", player2: "B", startsAt: "2026-10-06T19:40:00Z", timezone: "UTC", playType: "BOT", selection: "POINTS_SPREAD", pointsLine: -4.5, stake: 1, odds: 1.9, result: "WON" })).toMatchObject({ selection: "POINTS_SPREAD", pointsLine: -4.5 });
  });
});

