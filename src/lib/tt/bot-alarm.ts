import type { TtMatch } from "./queries";
import { botLabel, sweepLabel, type SweepPlay } from "./bot";

/** What these alarms need from Settings. */
export interface AlarmSettings {
  timezone: string;
  defaultReminderMinutes: number;
  useAverageOdds: boolean;
  averageOdds: number;
}

const base = (m: TtMatch, s: AlarmSettings, allowSimilar: boolean) => ({
  player1: m.home.name,
  player2: m.away.name,
  competition: m.league,
  startsAt: m.time,
  timezone: s.timezone,
  reminderMinutes: s.defaultReminderMinutes,
  screenshotIds: [] as string[],
  allowSimilar,
});

/**
 * A Matchups bot play as an alarm, the way the match sheet's Add alarm saves it at the bot's own line (74.5):
 * a bot play with its units, the O/U record at that line, and the furthest line it holds at.
 */
export function botPlayAlarm(m: TtMatch, s: AlarmSettings, allowSimilar = false, notes: string | null = null) {
  const bot = m.bot!;
  // The list's summary is at m.line (74.5, the bot's line too).
  const sum = m.line === bot.line ? m.summary.over : null;
  // BetsAPI's over/under odds are for its own line: only with a pick at that exact line.
  const atBookLine = m.odds.totalLine !== null && bot.line === m.odds.totalLine;
  const pickOdds = !atBookLine ? null : bot.pick === "OVER" ? m.odds.overOdds : m.odds.underOdds;
  // The list's EDGE is at m.line (74.5, the bot's line too).
  const e = m.line === bot.line ? m.edge : null;
  return {
    ...base(m, s, allowSimilar),
    playType: "BOT" as const,
    selection: bot.pick,
    pointsLine: bot.line,
    ouStats: sum?.of ? `${sum.n}/${sum.of - sum.n}` : null,
    ouHitRate: sum?.pct ?? null,
    edge: e && e.side === bot.pick ? e.edge : null,
    stakeUnits: bot.units,
    lineLimit: bot.limit,
    odds: pickOdds ?? (s.useAverageOdds ? s.averageOdds : null),
    notes,
  };
}

/** The note a sweep bot play's alarm is saved with ("streak" for the hot streak rule, to tell them apart later). */
export function sweepNote(play: Pick<SweepPlay, "kind">, who: string): string {
  return `Sweep bot play${play.kind === "streak" ? " (streak)" : ""}: ${who} 3-0`;
}

/** A sweep bot play as an alarm (a personal play, like every sweep), like the sheet's sweep Add alarm. */
export function sweepPlayAlarm(m: TtMatch, s: AlarmSettings, allowSimilar = false) {
  const play = m.sweep!;
  const who = play.player === "home" ? m.home.name : m.away.name;
  return {
    ...base(m, s, allowSimilar),
    playType: "PERSONAL" as const,
    selection: "SWEEP" as const,
    pointsLine: null,
    ouStats: null,
    ouHitRate: null,
    edge: null,
    stakeUnits: play.units,
    odds: null,
    notes: sweepNote(play, who),
  };
}

/** Every bot play among `matches` that hasn't started, one alarm per game: the O/U play when there's one (a sweep on the same game goes in its note), else the sweep. */
export function allBotPlayAlarms(matches: TtMatch[], s: AlarmSettings, now: Date) {
  return matches
    .filter((m) => m.status === 0 && Date.parse(m.time) > now.getTime() && (m.bot || m.sweep))
    .map((m) => {
      if (!m.bot) return { match: m, label: sweepLabel(m.sweep!), payload: sweepPlayAlarm(m, s) };
      const sweep = m.sweep
        ? `Also a sweep bot play${m.sweep.kind === "streak" ? " (streak)" : ""}: ${m.sweep.player === "home" ? m.home.name : m.away.name} 3-0 (${m.sweep.units}U).`
        : null;
      return { match: m, label: botLabel(m.bot), payload: botPlayAlarm(m, s, false, sweep) };
    });
}
