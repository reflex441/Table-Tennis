import { describe, expect, it } from "vitest";
import { createBetsApi, followedLeague, needsSetScores, parseEvent, parseOdds, unknownEvent } from "@/lib/tt/betsapi";
import {
  americanOdds,
  correctScores,
  DEFAULT_LINE,
  LINE_MAX,
  LINE_MIN,
  edge,
  inPeriod,
  isSplit,
  moneyline,
  rollingWindows,
  spreadStats,
  summarize,
  type H2HMatch,
} from "@/lib/tt/h2h";

/** Trimmed from BetsAPI's own table tennis sample (docs/samples/event_view.tabletennis.json). */
const SAMPLE = {
  id: "7559699",
  sport_id: "92",
  time: "1701855000",
  time_status: "3",
  league: { id: "22742", name: "Czech Liga Pro", cc: "cz" },
  home: { id: "721338", name: "Jan Pleskot", image_id: 0, cc: "cz" },
  away: { id: "607888", name: "Lubor Sulava", image_id: 0, cc: "cz" },
  ss: "3-2",
  scores: { "1": { home: "11", away: "7" }, "2": { home: "9", away: "11" }, "3": { home: "11", away: "5" }, "4": { home: "9", away: "11" }, "5": { home: "13", away: "11" } },
};

let nextId = 1;
/** A meeting from A's side: set points as "11-7 9-11 ...". */
function m(sets: string, daysAgo = 0): H2HMatch {
  const pairs = sets.split(" ").map((s) => s.split("-").map(Number));
  const aPoints = pairs.map((p) => p[0]);
  const bPoints = pairs.map((p) => p[1]);
  return {
    id: nextId++,
    time: new Date(Date.UTC(2026, 10, 30) - daysAgo * 86_400_000).toISOString(),
    league: "TT CUP",
    aSets: aPoints.filter((p, i) => p > bPoints[i]).length,
    bSets: aPoints.filter((p, i) => p < bPoints[i]).length,
    aPoints,
    bPoints,
  };
}

describe("BetsAPI table tennis data", () => {
  it("reads a finished match with each set's points", () => {
    const e = parseEvent(SAMPLE)!;
    expect(e).toMatchObject({
      id: 7559699,
      leagueId: 22742,
      league: "CZECH LIGA PRO",
      status: 3,
      home: { id: 721338, name: "Jan Pleskot" },
      away: { id: 607888, name: "Lubor Sulava" },
      homeSets: 3,
      awaySets: 2,
      homePoints: [11, 9, 11, 9, 13],
      awayPoints: [7, 11, 5, 11, 11],
    });
    expect(e.time.toISOString()).toBe("2023-12-06T09:30:00.000Z");
    expect(needsSetScores(e)).toBe(false);
  });

  it("an upcoming match has no score; a finished one listed without set points needs the event view", () => {
    const upcoming = parseEvent({ ...SAMPLE, time_status: "0", ss: null, scores: undefined })!;
    expect(upcoming).toMatchObject({ status: 0, homeSets: null, homePoints: [] });
    expect(needsSetScores(upcoming)).toBe(false);
    expect(needsSetScores(parseEvent({ ...SAMPLE, scores: undefined })!)).toBe(true);
  });

  it("only follows TT Cup, TT Elite and Czech Liga Pro; skips other sports and broken rows", () => {
    expect(followedLeague("TT Cup")).toBe("TT CUP");
    expect(followedLeague("TT Elite Series")).toBe("TT ELITE");
    expect(followedLeague("Czech Liga Pro")).toBe("CZECH LIGA PRO");
    expect(followedLeague("Setka Cup")).toBeNull();
    expect(followedLeague("Elite League")).toBeNull();
    expect(parseEvent({ ...SAMPLE, league: { id: "1", name: "Setka Cup" } })).toBeNull();
    expect(parseEvent({ ...SAMPLE, sport_id: "1" })).toBeNull();
    expect(parseEvent({ ...SAMPLE, home: { id: "x", name: "" } })).toBeNull();
    expect(parseEvent(null)).toBeNull();
  });

  it("a request with no answer in time gives a clear message and doesn't wait on the backup host too", async () => {
    const hosts: string[] = [];
    const fetchImpl = (async (url: string) => {
      hosts.push(new URL(url).host);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }) as unknown as typeof fetch;
    const api = createBetsApi({ token: "t", hosts: ["https://a.example", "https://b.example"], fetchImpl, timeoutMs: 5000 })!;
    await expect(api.events("ended", { leagueId: 1, day: "20261127" })).rejects.toThrow("BetsAPI didn't answer within 5 seconds - it's tried again next minute.");
    expect(hosts).toEqual(["a.example"]);
  });

  it("BetsAPI's own error (an event id it no longer takes) is tagged and not asked of the other host", async () => {
    const hosts: string[] = [];
    const fetchImpl = (async (url: string) => {
      hosts.push(new URL(url).host);
      return new Response(JSON.stringify({ success: 0, error: "PARAM_INVALID", error_detail: "event_id" }), { status: 200 });
    }) as unknown as typeof fetch;
    const api = createBetsApi({ token: "t", hosts: ["https://a.example", "https://b.example"], fetchImpl })!;
    const err = await api.odds(123).catch((e: unknown) => e);
    expect(err).toMatchObject({ message: "BetsAPI error: PARAM_INVALID (event_id)", code: "PARAM_INVALID" });
    expect(unknownEvent(err)).toBe(true);
    expect(unknownEvent(new Error("BetsAPI error: PARAM_INVALID (event_id)"))).toBe(false);
    expect(hosts).toEqual(["a.example"]);
  });

  it("a host that can't be reached falls back to the other one", async () => {
    const hosts: string[] = [];
    const fetchImpl = (async (url: string) => {
      hosts.push(new URL(url).host);
      if (hosts.length === 1) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ success: 1, results: [], pager: { total: 0 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const api = createBetsApi({ token: "t", hosts: ["https://a.example", "https://b.example"], fetchImpl })!;
    expect(await api.events("ended", { leagueId: 1 })).toEqual({ results: [], total: 0 });
    expect(hosts).toEqual(["a.example", "b.example"]);
  });

  it("reads pre-match odds: winner and total points line, newest before the start", () => {
    const o = parseOdds({
      results: {
        odds: {
          "92_1": [
            { home_od: "1.300", away_od: "3.400", ss: "1-0" },
            { home_od: "1.769", away_od: "2.300", ss: null },
            { home_od: "1.800", away_od: "2.200", ss: null },
          ],
          "92_3": [{ over_od: "1.833", handicap: "74.5", under_od: "1.909", ss: null }],
        },
      },
    });
    expect(o).toEqual({ homeOdds: 1.769, awayOdds: 2.3, totalLine: 74.5, overOdds: 1.833, underOdds: 1.909 });
    expect(parseOdds({ results: { odds: {} } })).toEqual({ homeOdds: null, awayOdds: null, totalLine: null, overOdds: null, underOdds: null });
    expect(americanOdds(2.3)).toBe("+130");
    expect(americanOdds(1.53)).toBe("-189");
  });
});

describe("H2H stats", () => {
  // Newest first. Totals: 97, 88, 52(+0 OT) ... worked out by hand below.
  const h2h = [
    m("6-11 11-9 11-5 11-13 9-11", 0), // B wins 3-2? A sets: 2, B: 3 - total 97, two OT? 11-13 is OT
    m("9-11 11-8 14-16 8-11", 1), // B 3-1, total 88, one OT (14-16)
    m("8-11 3-11 8-11", 5), // B 3-0 sweep, total 52
    m("11-6 11-7 5-11 8-11 11-9", 5), // A 3-2, total 90
    m("11-3 11-4 11-2", 9), // A 3-0 sweep, total 42
  ];

  it("summarises the meetings at a line", () => {
    const s = summarize(h2h, 74.5);
    expect(s).toMatchObject({ matches: 5, aWins: 2, bWins: 3, lastPoints: 97, scored: 5 });
    expect(s.over).toEqual({ n: 3, of: 5, pct: 60 });
    expect(s.sweep).toEqual({ n: 2, of: 5, pct: 40 });
    expect(s.fiveSets).toEqual({ n: 2, of: 5, pct: 40 });
    // Split = first two sets to different players: matches 1, 2 only.
    expect(s.split).toEqual({ n: 2, of: 5, pct: 40 });
    // First set over 18.5: 17, 20, 19, 17, 14 -> 2.
    expect(s.firstSetOver).toEqual({ n: 2, of: 5, pct: 40 });
    // Sets past 11: 11-13 and 14-16 -> 2 of 20 sets, 0.4 per match.
    expect(s.overtimeSets).toEqual({ n: 2, of: 20, pct: 10 });
    expect(s.overtimePerMatch).toBe(0.4);
    expect(s.avgPoints).toBe(73.8);
    expect(isSplit(h2h[3])).toBe(false);
  });

  it("every game starts at a 74.5 line, with a wide slider range", () => {
    expect(DEFAULT_LINE).toBe(74.5);
    // 16 either side of 74.5.
    expect(LINE_MIN).toBe(58.5);
    expect(LINE_MAX).toBe(90.5);
  });

  it("filters the meetings to this year or the last 6 months, in your timezone", () => {
    const at = (iso: string) => ({ ...h2h[0], id: nextId++, time: iso });
    const list = [at("2026-11-30T10:00:00Z"), at("2026-06-15T10:00:00Z"), at("2026-01-01T00:30:00Z"), at("2025-12-31T14:00:00Z"), at("2025-05-01T10:00:00Z")];
    const now = new Date("2026-12-01T10:00:00Z");
    expect(inPeriod(list, "all", "Australia/Sydney", now)).toHaveLength(5);
    // 2025-12-31 14:00 UTC is already 1 Jan 2026 (01:00) in Sydney.
    expect(inPeriod(list, "year", "Australia/Sydney", now)).toHaveLength(4);
    expect(inPeriod(list, "year", "UTC", now)).toHaveLength(3);
    expect(inPeriod(list, "6m", "Australia/Sydney", now)).toHaveLength(2);
  });

  it("rolling windows count only the most recent meetings", () => {
    const [l5, l10] = rollingWindows(h2h, 74.5, [2, 10]);
    expect(l5).toMatchObject({ size: 2, n: 2, avgPoints: 92.5, over: { n: 2, of: 2, pct: 100 } });
    expect(l10).toMatchObject({ size: 10, n: 5, over: { pct: 60 } });
  });

  it("spread: the points margin plus the handicap, with pushes and margin buckets", () => {
    // A's margins: 48-49=-1, 42-46=-4, 19-33=-14, 46-44=+2, 33-9=+24 -> avg 1.4; -3.5 needs +4 or more.
    const minus = spreadStats(h2h, "a", -3.5);
    expect(minus.covers).toEqual({ n: 1, of: 5, pct: 20 });
    expect(minus.avgMargin).toBe(1.4);
    expect(minus.buckets.find((b) => b.label === "+5 to +9")).toMatchObject({ n: 0, covers: "yes" });
    expect(minus.buckets.find((b) => b.label === "+1 to +4")).toMatchObject({ n: 1, covers: "some" });
    expect(minus.buckets.find((b) => b.label === "-1 to -4")).toMatchObject({ n: 2, covers: "no" });
    // B's margins 1, 4, 14, -2, -24: at +4 all but -24 cover; at +2, the -2 is a push.
    expect(spreadStats(h2h, "b", 4).covers.n).toBe(4);
    expect(spreadStats(h2h, "b", 2).pushes).toBe(1);
  });

  it("correct scores from each player's side, with the most common highlighted", () => {
    const c = correctScores(h2h);
    expect(c.a).toEqual({ "3-0": 1, "3-1": 0, "3-2": 1 });
    expect(c.b).toEqual({ "3-0": 1, "3-1": 1, "3-2": 1 });
    expect(c.of).toBe(5);
    expect(c.top).toEqual({ side: "a", score: "3-0" });
  });

  it("moneyline blends the bookmaker (margin removed) with the H2H, pulled towards 50%", () => {
    const ml = moneyline(h2h, { homeOdds: 2.3, awayOdds: 1.53 });
    // Bookmaker: (1/2.3)/(1/2.3+1/1.53) = 39.9%; all 5: (2+2)/9 = 44.4%; last 5 the same -> (2*39.9 + 44.4 + 44.4) / 4 = 42.2.
    expect(ml.a).toBe(42);
    expect(ml.parts.map((p) => p.a)).toEqual([40, 44, 44]);
    expect(ml.lastFive).toEqual(["L", "L", "L", "W", "W"]);
    expect(moneyline([], { homeOdds: null, awayOdds: null }).a).toBeNull();
  });

  it("EDGE: the weighted signals toward the side more meetings went", () => {
    // O: 100 points, a split, first set 20, 5 sets. U: 42 points, a 3-0, first set 14.
    const O = () => m("11-9 9-11 11-9 9-11 11-9");
    const U = () => m("11-3 11-3 11-3");
    const over = edge([U(), O(), O(), O(), O(), O(), O(), O(), O(), U()]);
    // Every rate toward the over is 80% -> 0.6, the sample 10/80 = 0.125:
    // (0.6 x (2.5 + 1.5 + 1 + 0.75 + 0.5 + 0.5 + 0.5 + 0.25) + 0.125 x 1.5) / 9 = 52%.
    expect(over).toMatchObject({ side: "OVER", edge: 52, meetings: 10 });
    expect(over!.signals.map((x) => [x.label, x.pct, x.score, x.weight])).toEqual([
      ["H2H O/U rate", 80, 0.6, 2.5],
      ["Sample size (10/80)", 13, 0.125, 1.5],
      ["Last 20", 80, 0.6, 1.5],
      ["Last 10", 80, 0.6, 1],
      ["Last 5", 80, 0.6, 0.75],
      ["No sweep", 80, 0.6, 0.5],
      ["Split", 80, 0.6, 0.5],
      ["1st set over 18.5", 80, 0.6, 0.5],
      ["5 sets (last 20)", 80, 0.6, 0.25],
    ]);
    // The same the other way: sweeps, no splits and short first sets point under.
    expect(edge([U(), U(), U(), U(), O()])).toMatchObject({ side: "UNDER", edge: 51 });
    // A tie is UNDER, and anything pointing the other way scores 0 (splits for an under lean).
    const splitUnder = () => m("11-9 9-11 11-3"); // 54 points, a split
    const under = edge([splitUnder(), splitUnder(), splitUnder(), O(), O(), O()])!;
    expect(under.side).toBe("UNDER");
    expect(under.signals.find((x) => x.label === "No split")).toMatchObject({ pct: 0, score: 0 });
    expect(under.signals.find((x) => x.label === "H2H O/U rate")).toMatchObject({ pct: 50, score: 0 });
    // Fewer than 5 meetings: no EDGE. A higher line flips it.
    expect(edge([O(), O(), O(), O()])).toBeNull();
    expect(edge(h2h, 89.5)).toMatchObject({ side: "UNDER" }); // over 89.5: 97 and 90 only
    // 80+ meetings all one way: 100.
    expect(edge(Array.from({ length: 80 }, O))).toMatchObject({ side: "OVER", edge: 100 });
  });
});
