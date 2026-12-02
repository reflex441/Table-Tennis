import { DEFAULT_LINE, LINE_MAX, totalPoints, withPoints, type H2HMatch } from "./h2h";

/**
 * Bot plays: the profile that made money on the bot's picks. From 899 settled
 * bets (2 Oct - 1 Dec 2026), with the H2H as it was when each was played:
 * OVERs with 25+ meetings and the over hitting 70%+ of them at 74.5 won 68% of
 * 110 picks, +23.5% a unit, the same in both halves of the period; at 75%+
 * they won 75% (+34%). The rest of the bot's picks made +7% and lost money in
 * the second half. UNDERs with the same profile lost (-7% on 30), so bot plays
 * are overs only.
 *
 * Bookmakers move the line, so a play only holds up to a line: the last one
 * where the over still hit 70%+. Past it, it's no longer a bot play (bets
 * placed past it won 38%). Every meeting stored counts (up to two years), the
 * way the bot counts them: the 2026-only numbers did worse.
 */
export const BOT_RULE = {
  minMeetings: 25,
  /** Over % at the line, rounded the way the page shows it. */
  minRate: 70,
  strongRate: 75,
  line: DEFAULT_LINE,
  units: 1,
  strongUnits: 1.5,
} as const;

export interface BotPlay {
  pick: "OVER";
  /** The line it's judged at (74.5). */
  line: number;
  /** 1.5 at 75%+, else 1. */
  units: number;
  /** Over % at 74.5. */
  rate: number;
  /** Meetings with points. */
  meetings: number;
  /** The last line where the over is still 70%+: past it, not a bot play. */
  upTo: number;
}

const overPct = (totals: number[], line: number) => Math.round((totals.filter((t) => t > line).length / totals.length) * 100);

/** Why a match isn't a bot play (for the match sheet), or null when it is one. */
export type NotBotReason = { kind: "few"; meetings: number } | { kind: "rate"; rate: number; meetings: number } | { kind: "none" };

/** The bot play of these meetings (all of them, newest first), or null. */
export function botPlay(matches: H2HMatch[]): BotPlay | null {
  const totals = withPoints(matches).map(totalPoints);
  if (totals.length < BOT_RULE.minMeetings) return null;
  const rate = overPct(totals, BOT_RULE.line);
  if (rate < BOT_RULE.minRate) return null;
  let upTo = BOT_RULE.line;
  while (upTo + 1 <= LINE_MAX && overPct(totals, upTo + 1) >= BOT_RULE.minRate) upTo += 1;
  return { pick: "OVER", line: BOT_RULE.line, units: rate >= BOT_RULE.strongRate ? BOT_RULE.strongUnits : BOT_RULE.units, rate, meetings: totals.length, upTo };
}

/** Why it isn't a bot play. */
export function notBotReason(matches: H2HMatch[]): NotBotReason {
  const totals = withPoints(matches).map(totalPoints);
  if (!totals.length) return { kind: "none" };
  if (totals.length < BOT_RULE.minMeetings) return { kind: "few", meetings: totals.length };
  return { kind: "rate", rate: overPct(totals, BOT_RULE.line), meetings: totals.length };
}

/** Still a bot play at the bookmaker's line? (Lower lines are better for an over.) */
export const botHoldsAt = (play: BotPlay | null, line: number): boolean => play !== null && line <= play.upTo;

/** "1.5U O74.5" */
export const botLabel = (play: BotPlay) => `${play.units}U O${play.line}`;
