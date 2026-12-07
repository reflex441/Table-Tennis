import { DateTime } from "luxon";

/**
 * Head-to-head stats of two table tennis players, from their past matches
 * (finished, with set scores). Every match is turned round so player A is the
 * first player of the upcoming match. Client-safe: the match sheet works the
 * numbers out again in the browser when a slider moves.
 */

export interface H2HMatch {
  id: number;
  time: string;
  league: string;
  aSets: number;
  bSets: number;
  /** Points in each set (A's and B's), in order. */
  aPoints: number[];
  bPoints: number[];
}

export interface Rate {
  n: number;
  of: number;
  pct: number | null;
}

const rate = (n: number, of: number): Rate => ({ n, of, pct: of ? Math.round((n / of) * 100) : null });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Matches with every set's points known. */
export const withPoints = (ms: H2HMatch[]) => ms.filter((m) => m.aPoints.length > 0 && m.aPoints.length === m.bPoints.length && m.aPoints.length >= m.aSets + m.bSets);

export const totalPoints = (m: H2HMatch) => sum(m.aPoints) + sum(m.bPoints);
export const firstSetPoints = (m: H2HMatch) => (m.aPoints[0] ?? 0) + (m.bPoints[0] ?? 0);
/** Won 3-0 by either player. */
export const isSweep = (m: H2HMatch) => Math.min(m.aSets, m.bSets) === 0 && Math.max(m.aSets, m.bSets) === 3;
/** The first two sets went to different players (1-1 after two sets). */
export const isSplit = (m: H2HMatch) => m.aPoints.length >= 2 && m.aPoints[0] > m.bPoints[0] !== m.aPoints[1] > m.bPoints[1];
export const isFiveSets = (m: H2HMatch) => m.aSets + m.bSets === 5;
/** Sets that went past 11 (deuce, e.g. 13-11). */
export const overtimeSets = (m: H2HMatch) => m.aPoints.filter((p, i) => Math.max(p, m.bPoints[i]) > 11).length;

export interface H2HSummary {
  matches: number;
  aWins: number;
  bWins: number;
  lastTime: string | null;
  lastPoints: number | null;
  /** Matches with set scores (the point stats use these). */
  scored: number;
  over: Rate;
  sweep: Rate;
  split: Rate;
  fiveSets: Rate;
  /** First set over 18.5 points. */
  firstSetOver: Rate;
  /** Sets past 11: per match, and as a share of all sets. */
  overtimePerMatch: number | null;
  overtimeSets: Rate;
  avgPoints: number | null;
}

/** Everything on the list row and the top of the sheet, at a total points line. Matches newest first. */
export function summarize(matches: H2HMatch[], line: number): H2HSummary {
  const scored = withPoints(matches);
  const totals = scored.map(totalPoints);
  const sets = sum(scored.map((m) => m.aPoints.length));
  const ot = sum(scored.map(overtimeSets));
  const last = scored[0] ?? null;
  return {
    matches: matches.length,
    aWins: matches.filter((m) => m.aSets > m.bSets).length,
    bWins: matches.filter((m) => m.bSets > m.aSets).length,
    lastTime: matches[0]?.time ?? null,
    lastPoints: last && last.id === matches[0]?.id ? totalPoints(last) : null,
    scored: scored.length,
    over: rate(totals.filter((t) => t > line).length, scored.length),
    sweep: rate(matches.filter(isSweep).length, matches.length),
    split: rate(scored.filter(isSplit).length, scored.length),
    fiveSets: rate(matches.filter(isFiveSets).length, matches.length),
    firstSetOver: rate(scored.filter((m) => firstSetPoints(m) > 18.5).length, scored.length),
    overtimePerMatch: scored.length ? round1(ot / scored.length) : null,
    overtimeSets: rate(ot, sets),
    avgPoints: scored.length ? round1(sum(totals) / scored.length) : null,
  };
}

/** How far ahead the Matchups page lists matches. */
export const UPCOMING_HOURS = 24;
/** At most this many (about 400 in 24 hours across the three leagues); the page says so if it's reached. */
export const UPCOMING_LIMIT = 1000;

/** Every game's stats start at this total points line (the slider moves it). */
export const DEFAULT_LINE = 74.5;
/** The line slider's range. */
export const LINE_MIN = 58.5;
export const LINE_MAX = 90.5;

/** The meetings a sheet's numbers are worked out from: all of them, this calendar year, or the last 6 months. */
export type Period = "all" | "year" | "6m";

/** Meetings in the period, in the viewer's timezone (newest first, as given). */
export function inPeriod(matches: H2HMatch[], period: Period, timezone: string, now = new Date()): H2HMatch[] {
  if (period === "all") return matches;
  const here = DateTime.fromJSDate(now, { zone: timezone });
  const from = (period === "year" ? here.startOf("year") : here.minus({ months: 6 })).toMillis();
  return matches.filter((m) => Date.parse(m.time) >= from);
}

export interface WindowRow {
  size: number;
  /** Matches in it (fewer than `size` when the H2H is short). */
  n: number;
  over: Rate;
  avgPoints: number | null;
  sweep: Rate;
  split: Rate;
  firstSetOver: Rate;
}

/** The last 5 / 10 / 20 / 50 meetings (with set scores), newest first. */
export function rollingWindows(matches: H2HMatch[], line: number, sizes = [5, 10, 20, 50]): WindowRow[] {
  const scored = withPoints(matches);
  return sizes.map((size) => {
    const w = scored.slice(0, size);
    return {
      size,
      n: w.length,
      over: rate(w.filter((m) => totalPoints(m) > line).length, w.length),
      avgPoints: w.length ? round1(sum(w.map(totalPoints)) / w.length) : null,
      sweep: rate(w.filter(isSweep).length, w.length),
      split: rate(w.filter(isSplit).length, w.length),
      firstSetOver: rate(w.filter((m) => firstSetPoints(m) > 18.5).length, w.length),
    };
  });
}

export const SPREAD_BUCKETS = [
  { label: "+10 or more", min: 10, max: Infinity },
  { label: "+5 to +9", min: 5, max: 9 },
  { label: "+1 to +4", min: 1, max: 4 },
  { label: "0 (Push)", min: 0, max: 0 },
  { label: "-1 to -4", min: -4, max: -1 },
  { label: "-5 to -9", min: -9, max: -5 },
  { label: "-10 or less", min: -Infinity, max: -10 },
] as const;

export interface SpreadResult {
  covers: Rate;
  pushes: number;
  /** Average points margin of the chosen player. */
  avgMargin: number | null;
  /** How many matches ended with each margin, and whether that margin covers the spread (all / none / some of it). */
  buckets: { label: string; n: number; covers: "yes" | "no" | "some" }[];
}

/**
 * The points handicap: the chosen player's points margin (their points minus
 * the other's, over the whole match) plus the spread. Above 0 covers, 0 is a
 * push. Negative spread = favourite (-3.5 needs a margin of 4 or more).
 */
export function spreadStats(matches: H2HMatch[], side: "a" | "b", spread: number): SpreadResult {
  const scored = withPoints(matches);
  const margins = scored.map((m) => (side === "a" ? 1 : -1) * (sum(m.aPoints) - sum(m.bPoints)));
  const covered = margins.filter((d) => d + spread > 0).length;
  return {
    covers: rate(covered, margins.length),
    pushes: margins.filter((d) => d + spread === 0).length,
    avgMargin: margins.length ? round1(sum(margins) / margins.length) : null,
    buckets: SPREAD_BUCKETS.map((b) => {
      const lo = Math.max(b.min, -99);
      const hi = Math.min(b.max, 99);
      const best = hi + spread;
      const worst = lo + spread;
      return {
        label: b.label,
        n: margins.filter((d) => d >= b.min && d <= b.max).length,
        covers: worst > 0 ? "yes" : best <= 0 ? "no" : "some",
      };
    }),
  };
}

export type SetScore = "3-0" | "3-1" | "3-2";
export const SET_SCORES: SetScore[] = ["3-0", "3-1", "3-2"];

/** How each meeting ended, from each player's side (best of 5 only). */
export function correctScores(matches: H2HMatch[]): { a: Record<SetScore, number>; b: Record<SetScore, number>; of: number; top: { side: "a" | "b"; score: SetScore } | null } {
  const a = { "3-0": 0, "3-1": 0, "3-2": 0 };
  const b = { "3-0": 0, "3-1": 0, "3-2": 0 };
  let of = 0;
  for (const m of matches) {
    const score = `${Math.max(m.aSets, m.bSets)}-${Math.min(m.aSets, m.bSets)}`;
    if (!(SET_SCORES as string[]).includes(score)) continue;
    of++;
    (m.aSets > m.bSets ? a : b)[score as SetScore]++;
  }
  let top: { side: "a" | "b"; score: SetScore; n: number } | null = null;
  for (const side of ["a", "b"] as const) {
    for (const score of SET_SCORES) {
      const n = (side === "a" ? a : b)[score];
      if (n > 0 && (!top || n > top.n)) top = { side, score, n };
    }
  }
  return { a, b, of, top: top ? { side: top.side, score: top.score } : null };
}

export interface MoneylineResult {
  /** Player A's chance to win, 0-100 (B's is the rest). */
  a: number | null;
  /** What went into it: the bookmaker (margin removed), all meetings, the last 10. */
  parts: { label: string; a: number }[];
  /** A's last 5 meetings, newest first. */
  lastFive: ("W" | "L")[];
}

/**
 * One win probability from the bookmaker's odds (margin removed, weight 2),
 * the whole H2H record and the last 10 meetings (weight 1 each). Small
 * samples are pulled towards 50% (+2 wins and +2 losses).
 */
export function moneyline(matches: H2HMatch[], odds: { homeOdds: number | null; awayOdds: number | null }): MoneylineResult {
  const parts: { label: string; a: number; w: number }[] = [];
  if (odds.homeOdds && odds.awayOdds && odds.homeOdds > 1 && odds.awayOdds > 1) {
    const ia = 1 / odds.homeOdds;
    const ib = 1 / odds.awayOdds;
    parts.push({ label: "Bookmaker odds", a: ia / (ia + ib), w: 2 });
  }
  const decided = matches.filter((m) => m.aSets !== m.bSets);
  const wins = (ms: H2HMatch[]) => ms.filter((m) => m.aSets > m.bSets).length;
  if (decided.length) parts.push({ label: `All ${decided.length} meetings`, a: (wins(decided) + 2) / (decided.length + 4), w: 1 });
  const recent = decided.slice(0, 10);
  if (recent.length >= 3) parts.push({ label: `Last ${recent.length} meetings`, a: (wins(recent) + 2) / (recent.length + 4), w: 1 });
  const weight = sum(parts.map((p) => p.w));
  return {
    a: weight ? Math.round((sum(parts.map((p) => p.a * p.w)) / weight) * 100) : null,
    parts: parts.map((p) => ({ label: p.label, a: Math.round(p.a * 100) })),
    lastFive: decided.slice(0, 5).map((m) => (m.aSets > m.bSets ? "W" : "L")),
  };
}

export interface EdgeSignal {
  label: string;
  weight: number;
  /** The rate toward the EDGE side (0-100), or the sample size as a % of 80 meetings. */
  pct: number;
  /** (rate - 50%) x 2, 0 when it points the other way; the sample size is n / 80 (at most 1). */
  score: number;
}

export interface EdgeResult {
  side: "OVER" | "UNDER";
  /** 0-100: the weighted average of the signals' scores. */
  edge: number;
  /** Meetings with scores it's worked out from. */
  meetings: number;
  /** The signals used (a smaller one with fewer than 5 meetings of data is left out). */
  signals: EdgeSignal[];
}

/** EDGE weights; the smaller signals need EDGE_MIN_DATA meetings of data. */
export const EDGE_WEIGHTS = { overall: 2.5, sample: 1.5, last20: 1.5, last10: 1, last5: 0.75, sweep: 0.5, split: 0.5, firstSet: 0.5, fiveSets: 0.25 } as const;
export const EDGE_MIN_MEETINGS = 5;
/** Meetings for a full sample-size score. */
export const EDGE_FULL_SAMPLE = 80;

/**
 * EDGE at a total points line (74.5 on the list): how strongly the H2H leans one way, 0-100.
 * The side is the one more meetings went (a tie is UNDER); each signal's rate toward that
 * side scores (rate - 50%) x 2 (0 if it points the other way); the score is their weighted
 * average x 100. Fewer sweeps, more splits, more first sets over 18.5 and more 5-setters
 * point OVER. Needs 5+ meetings with scores. Matches newest first.
 */
export function edge(matches: H2HMatch[], line: number = DEFAULT_LINE): EdgeResult | null {
  const scored = withPoints(matches);
  if (scored.length < EDGE_MIN_MEETINGS) return null;
  const overs = scored.filter((m) => totalPoints(m) > line).length;
  const side = overs > scored.length - overs ? "OVER" : "UNDER";
  const toward = (ms: H2HMatch[]) => ms.filter((m) => totalPoints(m) > line === (side === "OVER")).length / ms.length;
  // A rate that points OVER when high (split, first set, 5 sets), or UNDER when high (sweeps).
  const lean = (n: number, of: number, overWhenHigh: boolean) => (overWhenHigh === (side === "OVER") ? n / of : 1 - n / of);
  const score = (r: number) => Math.max(0, (r - 0.5) * 2);
  const signals: EdgeSignal[] = [];
  const add = (label: string, weight: number, rate: number, s = score(rate)) => signals.push({ label, weight, pct: Math.round(rate * 100), score: Math.round(s * 1000) / 1000 });
  const W = EDGE_WEIGHTS;
  add("H2H O/U rate", W.overall, toward(scored));
  const sample = Math.min(1, scored.length / EDGE_FULL_SAMPLE);
  add(`Sample size (${scored.length}/${EDGE_FULL_SAMPLE})`, W.sample, sample, sample);
  add("Last 20", W.last20, toward(scored.slice(0, 20)));
  add("Last 10", W.last10, toward(scored.slice(0, 10)));
  add("Last 5", W.last5, toward(scored.slice(0, 5)));
  const enough = (of: number) => of >= EDGE_MIN_MEETINGS;
  if (enough(matches.length)) add(side === "OVER" ? "No sweep" : "Sweep", W.sweep, lean(matches.filter(isSweep).length, matches.length, false));
  if (enough(scored.length)) add(side === "OVER" ? "Split" : "No split", W.split, lean(scored.filter(isSplit).length, scored.length, true));
  if (enough(scored.length)) add(side === "OVER" ? "1st set over 18.5" : "1st set under 18.5", W.firstSet, lean(scored.filter((m) => firstSetPoints(m) > 18.5).length, scored.length, true));
  const recent = matches.slice(0, 20);
  if (enough(recent.length)) add(side === "OVER" ? "5 sets (last 20)" : "Under 5 sets (last 20)", W.fiveSets, lean(recent.filter(isFiveSets).length, recent.length, true));
  const weights = signals.reduce((a, x) => a + x.weight, 0);
  const total = signals.reduce((a, x) => a + x.weight * x.score, 0);
  return { side, edge: Math.round((total / weights) * 100), meetings: scored.length, signals };
}

/** EDGE bar colour: green at 70+, gold at 50-69, grey below. */
export const edgeTone = (score: number) => (score >= 70 ? "strong" : score >= 50 ? "fair" : "weak");

/** Decimal odds as American (+130 / -189), the way the match list shows them. */
export function americanOdds(decimal: number | null): string | null {
  if (!decimal || decimal <= 1) return null;
  return decimal >= 2 ? `+${Math.round((decimal - 1) * 100)}` : `-${Math.round(100 / (decimal - 1))}`;
}
