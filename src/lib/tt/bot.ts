import { DateTime } from "luxon";
import { DEFAULT_LINE, LINE_MAX, LINE_MIN, firstSetPoints, isSplit, isSweep, totalPoints, withPoints, type H2HMatch } from "./h2h";

/**
 * Bot plays: over or under 74.5, judged on the two players' H2H.
 *
 * Each side gets a score: its O/U % at the line from several windows,
 * weighted so the past year counts most, with the historical hit rate (every
 * meeting stored) close behind, then the last 50, the rolling windows (last
 * 20 / 10 / 5) and the last 6 months. The sweep, split and first set over 18.5
 * rates (past year) move it: an over wants a low sweep rate, a high split
 * rate and a high O18.5; an under the opposite. They go together: across 317
 * pairs, the over % moved with sweep -0.92, split +0.77, O18.5 +0.59.
 *
 * The more meetings, the more confident: 20-24 take 4 points off, 25-39
 * take 2, 60-99 add 2, 100+ add 4. An over scoring 74+ (with 20+ meetings,
 * 15+ of them in the past year) is a bot play, 1U. Bookmakers move the line,
 * so a play holds up to a line: the highest one still scoring 74+. Past it,
 * it's no longer a bot play.
 *
 * Set from 899 settled bets (2 Oct - 1 Dec 2026), each scored with the H2H as
 * it was when it was played. The bot's overs scoring 74+ won 66% of 179, +19.5%
 * a unit (+21% before 9 Nov, +18% after): more profit than any other
 * threshold (70+: +15.9%, 78+: +14.2%). Without the sweep / split / O18.5
 * points it fell to +13%, without the meeting points to +14%. Higher scores
 * didn't win more (79+: +11-16% against +31-37% at 73-78), so it's 1U flat.
 * Unders lost money at every threshold after 9 November (-7% to -22%), so
 * they're not bot plays (BOT_RULE.unders turns them back on); bets placed past
 * the line limit won 38%.
 */
export const BOT_RULE = {
  line: DEFAULT_LINE,
  /** How much each window's O/U % counts (out of 100): the past year most, the historical hit rate close behind. */
  weights: { year: 30, all: 28, l50: 15, l20: 10, l10: 7, l5: 5, sixMonths: 5 },
  /** Bot play from this score, with this many meetings in all and in the past year. */
  minScore: 74,
  minMeetings: 20,
  minYearMeetings: 15,
  /** More meetings, more confidence: points by how many there are (from this many up). */
  meetingPoints: [
    [100, 4],
    [60, 2],
    [40, 0],
    [25, -2],
    [0, -4],
  ] as [number, number][],
  /** Flat: higher scores didn't win more. */
  units: 1,
  /** Unders lost money after 9 November at every threshold: off. */
  unders: false,
  /** Unders, when on: never more than this. */
  underMaxUnits: 1,
  /** Each supporting stat (past year) that agrees with the pick adds this; each against it takes it off. */
  supportPoints: 3,
  /** Low / high (roughly the bottom and top third of pairs). */
  sweep: { low: 15, high: 30 },
  split: { low: 45, high: 55 },
  firstSetOver: { low: 48, high: 58 },
  /** Half stake on an under once the clear underdog has beaten the favourite this many times today. */
  underdogWinsToday: 2,
  /** "Today": the calendar day where the leagues play. */
  dayZone: "Europe/Prague",
  /** Each player's games (any opponent) shown as "2-1 today": the hours before the match. */
  formHours: 6,
} as const;

export type BotPick = "OVER" | "UNDER";
export type Part = keyof typeof BOT_RULE.weights;
export type SupportStat = "sweep" | "split" | "firstSetOver";

export interface PartCheck {
  part: Part;
  weight: number;
  /** Meetings in it (with points). */
  n: number;
  /** The pick side's %, rounded like the page. */
  rate: number | null;
}
export interface SupportCheck {
  stat: SupportStat;
  /** The stat's % over the past year. */
  value: number | null;
  /** + agrees with the pick, - goes against it, 0 neither. */
  points: number;
}
/** One side checked at one line. */
export interface SideCheck {
  pick: BotPick;
  line: number;
  parts: PartCheck[];
  support: SupportCheck[];
  /** Points for how many meetings there are. */
  meetingPoints: number;
  /** The weighted O/U % plus the supporting stats' and the meetings' points. */
  score: number | null;
  meetings: number;
  yearMeetings: number;
  ok: boolean;
}

export interface BotPlay {
  pick: BotPick;
  /** The line it's judged at (74.5). */
  line: number;
  units: number;
  /** Its score at 74.5. */
  score: number;
  /** Meetings with points (all of them). */
  meetings: number;
  /** The checks at 74.5. */
  check: SideCheck;
  /** Over: the highest line it still holds at. Under: the lowest. Past it, not a bot play. */
  limit: number;
  /** Half stake: the clear underdog has already beaten this favourite 2+ times today (unders only). */
  formCut: "home" | "away" | null;
  /** How many times the underdog has beaten the favourite today (when formCut is set). */
  underdogWins: number;
}

interface Scored {
  ms: number;
  total: number;
  sweep: boolean;
  split: boolean;
  firstSetOver: boolean;
}
/** The meetings the score looks at, newest first. */
export interface Pools {
  all: Scored[];
  year: Scored[];
  sixMonths: Scored[];
}

/** Meetings with points (any order), as every meeting, the past year and the last 6 months before `at`. */
export function pools(matches: H2HMatch[], at: Date): Pools {
  const t = DateTime.fromJSDate(at, { zone: "utc" });
  const yearStart = t.minus({ years: 1 }).toMillis();
  const sixStart = t.minus({ months: 6 }).toMillis();
  const all = withPoints(matches)
    .map((m): Scored => ({ ms: Date.parse(m.time), total: totalPoints(m), sweep: isSweep(m), split: isSplit(m), firstSetOver: firstSetPoints(m) > 18.5 }))
    .filter((m) => m.ms < at.getTime())
    .sort((a, b) => b.ms - a.ms);
  return { all, year: all.filter((m) => m.ms >= yearStart), sixMonths: all.filter((m) => m.ms >= sixStart) };
}

const pct = (ms: Scored[], hit: (m: Scored) => boolean) => (ms.length ? Math.round((ms.filter(hit).length / ms.length) * 100) : null);

/** The score of one side at one line. */
export function checkSide(p: Pools, pick: BotPick, line: number): SideCheck {
  const side = (m: Scored) => (pick === "OVER" ? m.total > line : m.total < line);
  const w = BOT_RULE.weights;
  const windows: [Part, Scored[]][] = [
    ["year", p.year],
    ["all", p.all],
    ["l50", p.all.slice(0, 50)],
    ["l20", p.all.slice(0, 20)],
    ["l10", p.all.slice(0, 10)],
    ["l5", p.all.slice(0, 5)],
    ["sixMonths", p.sixMonths],
  ];
  const parts = windows.map(([part, ms]): PartCheck => ({ part, weight: w[part], n: ms.length, rate: pct(ms, side) }));
  const used = parts.filter((x) => x.rate !== null);
  const weightSum = used.reduce((s, x) => s + x.weight, 0);
  const base = weightSum ? used.reduce((s, x) => s + x.weight * x.rate!, 0) / weightSum : null;

  // Sweep, split and O18.5 over the past year (every meeting when there's none in it).
  const src = p.year.length ? p.year : p.all;
  const sign = pick === "OVER" ? 1 : -1;
  const lean = (value: number | null, band: { low: number; high: number }, overLikesHigh: boolean) => {
    if (value === null) return 0;
    const forOver = value >= band.high ? (overLikesHigh ? 1 : -1) : value <= band.low ? (overLikesHigh ? -1 : 1) : 0;
    return sign * forOver * BOT_RULE.supportPoints;
  };
  const sweep = pct(src, (m) => m.sweep);
  const split = pct(src, (m) => m.split);
  const firstSetOver = pct(src, (m) => m.firstSetOver);
  const support: SupportCheck[] = [
    { stat: "sweep", value: sweep, points: lean(sweep, BOT_RULE.sweep, false) },
    { stat: "split", value: split, points: lean(split, BOT_RULE.split, true) },
    { stat: "firstSetOver", value: firstSetOver, points: lean(firstSetOver, BOT_RULE.firstSetOver, true) },
  ];
  const meetingPoints = BOT_RULE.meetingPoints.find(([from]) => p.all.length >= from)?.[1] ?? 0;
  const score = base === null ? null : Math.round(base + support.reduce((s, x) => s + x.points, 0) + meetingPoints);
  const enough = p.all.length >= BOT_RULE.minMeetings && p.year.length >= BOT_RULE.minYearMeetings;
  return { pick, line, parts, support, meetingPoints, score, meetings: p.all.length, yearMeetings: p.year.length, ok: score !== null && score >= BOT_RULE.minScore && enough };
}

/** The bot play of these meetings (the pair's, as of `at` = the match's start), or null. */
export function botPlay(matches: H2HMatch[], at: Date): BotPlay | null {
  const p = pools(matches, at);
  for (const pick of BOT_RULE.unders ? (["OVER", "UNDER"] as const) : (["OVER"] as const)) {
    const check = checkSide(p, pick, BOT_RULE.line);
    if (!check.ok) continue;
    const step = pick === "OVER" ? 1 : -1;
    let limit = BOT_RULE.line;
    while (limit + step <= LINE_MAX && limit + step >= LINE_MIN && checkSide(p, pick, limit + step).ok) limit += step;
    const units = pick === "OVER" ? BOT_RULE.units : Math.min(BOT_RULE.units, BOT_RULE.underMaxUnits);
    return { pick, line: BOT_RULE.line, units, score: check.score!, meetings: p.all.length, check, limit, formCut: null, underdogWins: 0 };
  }
  return null;
}

/** For a match that isn't a bot play: the better side's checks at 74.5 (to show what's missing). */
export function closestSide(matches: H2HMatch[], at: Date): SideCheck | null {
  const p = pools(matches, at);
  if (!p.all.length) return null;
  const over = checkSide(p, "OVER", BOT_RULE.line);
  const under = checkSide(p, "UNDER", BOT_RULE.line);
  if (!BOT_RULE.unders) under.ok = false;
  return (over.score ?? 0) >= (under.score ?? 0) ? over : under;
}

/** Still a bot play at the bookmaker's line? (Lower is better for an over, higher for an under.) */
export const botHoldsAt = (play: BotPlay | null, line: number): boolean => play !== null && (play.pick === "OVER" ? line <= play.limit : line >= play.limit);

/** "1.5U O74.5" / "1U U74.5" */
export const botLabel = (play: BotPlay) => `${play.units}U ${play.pick === "OVER" ? "O" : "U"}${play.line}`;

/** "up to 77.5" / "down to 72.5" */
export const limitText = (pick: BotPick | string, limit: number) => `${pick === "UNDER" ? "down" : "up"} to ${limit}`;

export const PART_NAMES: Record<Part, string> = { year: "Past year", l50: "Last 50", l20: "Last 20", l10: "Last 10", l5: "Last 5", sixMonths: "Last 6 months", all: "All meetings" };
export const SUPPORT_NAMES: Record<SupportStat, string> = { sweep: "Sweep", split: "Split", firstSetOver: "O18.5 S1" };

// --- today ---

/** The pair's meetings earlier today (the leagues' calendar day), and how many each won (A = home). */
export function todayH2H(matches: H2HMatch[], at: Date): { played: number; home: number; away: number } {
  const day = DateTime.fromJSDate(at, { zone: BOT_RULE.dayZone }).toISODate();
  let home = 0;
  let away = 0;
  for (const m of matches) {
    const t = Date.parse(m.time);
    if (t >= at.getTime() || DateTime.fromMillis(t, { zone: BOT_RULE.dayZone }).toISODate() !== day) continue;
    if (m.aSets > m.bSets) home++;
    else if (m.bSets > m.aSets) away++;
  }
  return { played: home + away, home, away };
}

/**
 * The clear favourite: odds of 1.50 or shorter (-200), or, without odds, 70%+
 * of the H2H wins over 10+ meetings.
 */
export function clearFavourite(odds: { homeOdds: number | null; awayOdds: number | null }, homeWins: number, awayWins: number): "home" | "away" | null {
  const { homeOdds: h, awayOdds: a } = odds;
  if (h && a) return h <= 1.5 && h < a ? "home" : a <= 1.5 && a < h ? "away" : null;
  const n = homeWins + awayWins;
  if (n < 10) return null;
  return homeWins / n >= 0.7 ? "home" : awayWins / n >= 0.7 ? "away" : null;
}

/** An under whose clear underdog has already beaten the favourite 2+ times today: half stake. */
export function withToday(play: BotPlay | null, favourite: "home" | "away" | null, today: { home: number; away: number }): BotPlay | null {
  if (!play || play.pick !== "UNDER" || !favourite) return play;
  const underdogWins = favourite === "home" ? today.away : today.home;
  if (underdogWins < BOT_RULE.underdogWinsToday) return play;
  return { ...play, units: play.units / 2, formCut: favourite, underdogWins };
}

// --- each player's games today (shown, not used by the rule) ---

export interface PlayerForm {
  played: number;
  won: number;
  lost: number;
}
export interface MatchForm {
  home: PlayerForm;
  away: PlayerForm;
}

// --- sweep bot plays ---

/**
 * Sweep bot plays: one player won 3-0 in 40%+ of 20+ meetings, and in 40%+ of
 * the last 10 too. Your sweep bets where this held won 49% (+75% a unit, 47
 * bets, both halves of Oct-Nov) against 30% (+15%) for the rest, so 1U. Saved
 * as a personal sweep (like every sweep).
 */
export const SWEEP_RULE = { minMeetings: 20, minRate: 40, recent: 10, minRecentRate: 40, units: 1 } as const;

/**
 * Hot streak sweep plays: a player sweeping lately, whatever his record over
 * every meeting: 3-0 in 50%+ of the last 10 meetings and 40%+ of the last 5
 * (still going), with 10+ meetings. 1U like SWEEP_RULE, but not backed by
 * past results like it, so labelled "streak" to be told apart in your bets.
 * SWEEP_RULE comes first when both hold.
 */
export const SWEEP_STREAK_RULE = { minMeetings: 10, recent: 10, minRecentRate: 50, last: 5, minLastRate: 40, units: 1 } as const;

export interface SweepSide {
  player: "home" | "away";
  /** % of meetings he won 3-0. */
  rate: number;
  /** The same over the last 10. */
  recentRate: number;
  /** The same over the last 5. */
  lastRate: number;
}
export interface SweepPlay extends SweepSide {
  units: number;
  meetings: number;
  /** "record": SWEEP_RULE (every meeting and the last 10); "streak": SWEEP_STREAK_RULE (lately only). */
  kind: "record" | "streak";
}

/** Each player's 3-0 rate over every meeting before `at`, the last 10 and the last 5 (A = home). */
export function sweepSides(matches: H2HMatch[], at: Date): { meetings: number; sides: SweepSide[] } {
  const ms = matches.filter((m) => Date.parse(m.time) < at.getTime()).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const recent = ms.slice(0, SWEEP_RULE.recent);
  const last = ms.slice(0, SWEEP_STREAK_RULE.last);
  const rate = (xs: H2HMatch[], won: (m: H2HMatch) => boolean) => (xs.length ? Math.round((xs.filter(won).length / xs.length) * 100) : 0);
  const home = (m: H2HMatch) => m.aSets === 3 && m.bSets === 0;
  const away = (m: H2HMatch) => m.bSets === 3 && m.aSets === 0;
  return {
    meetings: ms.length,
    sides: [
      { player: "home", rate: rate(ms, home), recentRate: rate(recent, home), lastRate: rate(last, home) },
      { player: "away", rate: rate(ms, away), recentRate: rate(recent, away), lastRate: rate(last, away) },
    ],
  };
}

/** The side meeting SWEEP_RULE (best record first), else SWEEP_STREAK_RULE (hottest first), or null. */
export function sweepPlayFrom(meetings: number, sides: SweepSide[]): SweepPlay | null {
  if (meetings >= SWEEP_RULE.minMeetings) {
    const ok = sides.filter((s) => s.rate >= SWEEP_RULE.minRate && s.recentRate >= SWEEP_RULE.minRecentRate).sort((a, b) => b.rate - a.rate);
    if (ok.length) return { ...ok[0], units: SWEEP_RULE.units, meetings, kind: "record" };
  }
  if (meetings >= SWEEP_STREAK_RULE.minMeetings) {
    const hot = sides
      .filter((s) => s.recentRate >= SWEEP_STREAK_RULE.minRecentRate && s.lastRate >= SWEEP_STREAK_RULE.minLastRate)
      .sort((a, b) => b.recentRate - a.recentRate || b.lastRate - a.lastRate);
    if (hot.length) return { ...hot[0], units: SWEEP_STREAK_RULE.units, meetings, kind: "streak" };
  }
  return null;
}

/** The sweep bot play, or null. */
export function sweepPlay(matches: H2HMatch[], at: Date): SweepPlay | null {
  const { meetings, sides } = sweepSides(matches, at);
  return sweepPlayFrom(meetings, sides);
}

/** How a sweep play reads: "1U SWEEP" or "0.5U SWEEP (streak)". */
export function sweepLabel(play: Pick<SweepPlay, "units" | "kind">): string {
  return `${play.units}U SWEEP${play.kind === "streak" ? " (streak)" : ""}`;
}

/** Why it's a sweep play, in words (the player's name given). */
export function sweepWhy(play: SweepPlay, who: string): string {
  return play.kind === "record"
    ? `${who} won 3-0 in ${play.rate}% of ${play.meetings} meetings and ${play.recentRate}% of the last ${SWEEP_RULE.recent}`
    : `Hot streak: ${who} won 3-0 in ${play.recentRate}% of the last ${SWEEP_STREAK_RULE.recent} meetings and ${play.lastRate}% of the last ${SWEEP_STREAK_RULE.last} (${play.rate}% of all ${play.meetings})`;
}

/**
 * The stake at the bookmaker's line: an over is 1.5U only while it still
 * scores 78+ at that line (1U otherwise), unders 1U at most, halved when the
 * underdog has beaten the favourite 2+ times today. `check` is this side at
 * that line.
 */
export function unitsAt(play: BotPlay, check: SideCheck | null): number {
  if (!check || check.score === null) return play.units;
  const base = play.pick === "OVER" ? BOT_RULE.units : Math.min(BOT_RULE.units, BOT_RULE.underMaxUnits);
  return play.formCut ? base / 2 : base;
}
