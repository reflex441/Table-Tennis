import { DEFAULT_LINE, LINE_MAX, LINE_MIN, totalPoints, withPoints, type H2HMatch } from "./h2h";

/**
 * Bot plays: the profile that made money on the bot's picks. From 899 settled
 * bets (2 Oct - 1 Dec 2026), with the H2H as it was when each was played:
 * OVERs with 25+ meetings and the over hitting 70%+ of them at 74.5 won 68% of
 * 110 picks, +23.5% a unit, the same in both halves of the period; at 75%+
 * they won 75% (+34%). The rest of the bot's picks made +7% and lost money in
 * the second half.
 *
 * UNDERs use the same rule the other way round, at 1U at most: all the bot's
 * unders finished under 74.5 in 58% of 79 matches (+8% at 1.85), but 46% in
 * the second half, and a stronger under H2H didn't do better, so they're the
 * less proven side.
 *
 * Bookmakers move the line, so a play only holds up to a line: for an over the
 * last line still 70%+ over, for an under the lowest still 70%+ under. Past
 * it, it's no longer a bot play (bets placed past it won 38%). Every meeting
 * stored counts (up to two years), the way the bot counts them: the 2026-only
 * numbers did worse.
 */
export const BOT_RULE = {
  minMeetings: 25,
  /** Pick side % at the line, rounded the way the page shows it. */
  minRate: 70,
  strongRate: 75,
  line: DEFAULT_LINE,
  units: 1,
  /** Overs at 75%+. */
  strongUnits: 1.5,
  /** Unders: never more than this. */
  underMaxUnits: 1,
  /** "Today's" games: the ones in the hours before the match. */
  formHours: 6,
} as const;

export type BotPick = "OVER" | "UNDER";

export interface BotPlay {
  pick: BotPick;
  /** The line it's judged at (74.5). */
  line: number;
  units: number;
  /** The pick side's % at 74.5. */
  rate: number;
  /** Meetings with points. */
  meetings: number;
  /** Over: the highest line it still holds at. Under: the lowest. Past it, not a bot play. */
  limit: number;
  /** Half stake: the clear favourite has lost more than he's won today (unders only). */
  formCut: "home" | "away" | null;
}

const pct = (totals: number[], hit: (t: number) => boolean) => Math.round((totals.filter(hit).length / totals.length) * 100);

/** The bot play of these meetings (all of them, newest first), or null. */
export function botPlay(matches: H2HMatch[]): BotPlay | null {
  const totals = withPoints(matches).map(totalPoints);
  if (totals.length < BOT_RULE.minMeetings) return null;
  const { line, minRate } = BOT_RULE;
  const over = pct(totals, (t) => t > line);
  if (over >= minRate) {
    let limit = line;
    while (limit + 1 <= LINE_MAX && pct(totals, (t) => t > limit + 1) >= minRate) limit += 1;
    return { pick: "OVER", line, units: over >= BOT_RULE.strongRate ? BOT_RULE.strongUnits : BOT_RULE.units, rate: over, meetings: totals.length, limit, formCut: null };
  }
  const under = pct(totals, (t) => t < line);
  if (under >= minRate) {
    let limit = line;
    while (limit - 1 >= LINE_MIN && pct(totals, (t) => t < limit - 1) >= minRate) limit -= 1;
    return { pick: "UNDER", line, units: Math.min(BOT_RULE.units, BOT_RULE.underMaxUnits), rate: under, meetings: totals.length, limit, formCut: null };
  }
  return null;
}

/** Why a match isn't a bot play (for the match sheet). */
export type NotBotReason = { kind: "few"; meetings: number } | { kind: "rate"; pick: BotPick; rate: number; meetings: number } | { kind: "none" };

export function notBotReason(matches: H2HMatch[]): NotBotReason {
  const totals = withPoints(matches).map(totalPoints);
  if (!totals.length) return { kind: "none" };
  if (totals.length < BOT_RULE.minMeetings) return { kind: "few", meetings: totals.length };
  const over = pct(totals, (t) => t > BOT_RULE.line);
  const under = pct(totals, (t) => t < BOT_RULE.line);
  return over >= under ? { kind: "rate", pick: "OVER", rate: over, meetings: totals.length } : { kind: "rate", pick: "UNDER", rate: under, meetings: totals.length };
}

/** Still a bot play at the bookmaker's line? (Lower is better for an over, higher for an under.) */
export const botHoldsAt = (play: BotPlay | null, line: number): boolean => play !== null && (play.pick === "OVER" ? line <= play.limit : line >= play.limit);

/** "1.5U O74.5" / "1U U74.5" */
export const botLabel = (play: BotPlay) => `${play.units}U ${play.pick === "OVER" ? "O" : "U"}${play.line}`;

/** "up to 77.5" / "down to 72.5" */
export const limitText = (pick: BotPick | string, limit: number) => `${pick === "UNDER" ? "down" : "up"} to ${limit}`;

// --- today's form (a precaution, not proven) ---

/** A player's games in the hours before the match. */
export interface PlayerForm {
  played: number;
  won: number;
  lost: number;
}
export interface MatchForm {
  home: PlayerForm;
  away: PlayerForm;
}

/** Cold today: 2+ games and more lost than won. */
export const isCold = (f: PlayerForm) => f.played >= 2 && f.lost > f.won;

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

/** An under whose clear favourite has lost more than he's won today: half stake. */
export function withForm(play: BotPlay | null, favourite: "home" | "away" | null, form: MatchForm | null): BotPlay | null {
  if (!play || play.pick !== "UNDER" || !favourite || !form || !isCold(form[favourite])) return play;
  return { ...play, units: play.units / 2, formCut: favourite };
}
