import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { DEFAULT_LINE, UPCOMING_HOURS, UPCOMING_LIMIT, edge, summarize, type EdgeResult, type H2HMatch, type H2HSummary } from "./h2h";
import { nameKey, samePlayer } from "./names";
import { BOT_RULE, botPlay, clearFavourite, sweepPlay, todayH2H, withToday, type BotPlay, type MatchForm, type PlayerForm, type SweepPlay } from "./bot";

/** The match list (H2H page) and one match's sheet, from the stored BetsAPI matches. */

export interface TtOdds {
  homeOdds: number | null;
  awayOdds: number | null;
  totalLine: number | null;
  overOdds: number | null;
  underOdds: number | null;
}

export interface TtMatch {
  id: number;
  time: string;
  league: string;
  /** 0 = not started, 1 = in play. */
  status: number;
  home: { id: number; name: string };
  away: { id: number; name: string };
  odds: TtOdds;
  /** The line the stats use (74.5 for every game; the bookmaker's own is in odds.totalLine). */
  line: number;
  summary: H2HSummary;
  edge: EdgeResult | null;
  /** A bot play (see lib/tt/bot.ts): the pick, units, the checks behind it and the furthest line it holds at. */
  bot: BotPlay | null;
  /** A sweep bot play: one player 3-0 in 40%+ of 20+ meetings and of the last 10. */
  sweep: SweepPlay | null;
  /** Each player's games (any opponent) in the hours before this one. */
  form: MatchForm;
  /** The two players' meetings earlier today, and how many each won. */
  today: { played: number; home: number; away: number };
  /** The clear favourite (odds of 1.50 or shorter, else 70%+ of the H2H wins). */
  favourite: "home" | "away" | null;
}

export interface TtMatchDetail {
  match: TtMatch;
  /** Every finished meeting with the home player as A, newest first. */
  h2h: H2HMatch[];
}

type EventRow = {
  id: number;
  time: Date;
  league: string;
  status: number;
  homeId: number;
  awayId: number;
  homeSets: number | null;
  awaySets: number | null;
  homePoints: number[];
  awayPoints: number[];
};

/** A past meeting turned round so `aId` is player A. */
function orient(e: EventRow, aId: number): H2HMatch {
  const aHome = e.homeId === aId;
  return {
    id: e.id,
    time: e.time.toISOString(),
    league: e.league,
    aSets: (aHome ? e.homeSets : e.awaySets) ?? 0,
    bSets: (aHome ? e.awaySets : e.homeSets) ?? 0,
    aPoints: aHome ? e.homePoints : e.awayPoints,
    bPoints: aHome ? e.awayPoints : e.homePoints,
  };
}

/** Finished meetings (with a result) of each pair, newest first, keyed "lo:hi". */
async function meetings(prisma: PrismaClient, pairs: [number, number][], before: Date): Promise<Map<string, EventRow[]>> {
  const out = new Map<string, EventRow[]>();
  if (!pairs.length) return out;
  const rows = await prisma.$queryRaw<(EventRow & { pairLo: number; pairHi: number })[]>`
    SELECT "id", "time", "league", "status", "homeId", "awayId", "homeSets", "awaySets", "homePoints", "awayPoints", "pairLo", "pairHi"
      FROM "TtEvent"
     WHERE "status" = 3 AND "homeSets" IS NOT NULL AND "time" < ${before}
       AND ("pairLo", "pairHi") IN (${Prisma.join(pairs.map(([lo, hi]) => Prisma.sql`(${lo}, ${hi})`))})
     ORDER BY "time" DESC`;
  for (const r of rows) {
    const key = `${r.pairLo}:${r.pairHi}`;
    out.set(key, [...(out.get(key) ?? []), r]);
  }
  return out;
}

const pairOf = (a: number, b: number): [number, number] => [Math.min(a, b), Math.max(a, b)];

/** Every finished meeting of two players before `before`, newest first, with `aId` as player A. */
export async function pairMeetings(prisma: PrismaClient, aId: number, bId: number, before: Date): Promise<H2HMatch[]> {
  const pair = pairOf(aId, bId);
  return ((await meetings(prisma, [pair], before)).get(pair.join(":")) ?? []).map((e) => orient(e, aId));
}

const eventSelect = {
  id: true,
  time: true,
  league: true,
  status: true,
  homeId: true,
  awayId: true,
  homeOdds: true,
  awayOdds: true,
  totalLine: true,
  overOdds: true,
  underOdds: true,
} as const;

type UpcomingRow = Prisma.TtEventGetPayload<{ select: typeof eventSelect }>;

/** Each player's finished games (any opponent) in the hours before each match. */
async function dayForm(prisma: PrismaClient, rows: UpcomingRow[]): Promise<Map<number, MatchForm>> {
  const out = new Map<number, MatchForm>();
  if (!rows.length) return out;
  const windowMs = BOT_RULE.formHours * 3_600_000;
  const times = rows.map((r) => r.time.getTime());
  const ids = [...new Set(rows.flatMap((r) => [r.homeId, r.awayId]))];
  const games = await prisma.ttEvent.findMany({
    where: {
      status: 3,
      homeSets: { not: null },
      time: { gte: new Date(Math.min(...times) - windowMs), lt: new Date(Math.max(...times)) },
      OR: [{ homeId: { in: ids } }, { awayId: { in: ids } }],
    },
    select: { id: true, time: true, homeId: true, awayId: true, homeSets: true, awaySets: true },
  });
  const formOf = (playerId: number, before: Date, exceptId: number): PlayerForm => {
    const from = before.getTime() - windowMs;
    let won = 0;
    let lost = 0;
    for (const g of games) {
      if (g.id === exceptId || g.time >= before || g.time.getTime() < from || (g.homeId !== playerId && g.awayId !== playerId)) continue;
      const mine = g.homeId === playerId ? g.homeSets! : g.awaySets!;
      const theirs = g.homeId === playerId ? g.awaySets! : g.homeSets!;
      if (mine > theirs) won++;
      else if (theirs > mine) lost++;
    }
    return { played: won + lost, won, lost };
  };
  for (const r of rows) out.set(r.id, { home: formOf(r.homeId, r.time, r.id), away: formOf(r.awayId, r.time, r.id) });
  return out;
}

async function toMatches(prisma: PrismaClient, rows: UpcomingRow[], now: Date): Promise<{ match: TtMatch; h2h: H2HMatch[] }[]> {
  const ids = [...new Set(rows.flatMap((r) => [r.homeId, r.awayId]))];
  const players = new Map((await prisma.ttPlayer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  const past = await meetings(prisma, rows.map((r) => pairOf(r.homeId, r.awayId)), now);
  const forms = await dayForm(prisma, rows);
  return rows.map((r) => {
    const h2h = (past.get(pairOf(r.homeId, r.awayId).join(":")) ?? []).map((e) => orient(e, r.homeId));
    const odds: TtOdds = { homeOdds: r.homeOdds, awayOdds: r.awayOdds, totalLine: r.totalLine, overOdds: r.overOdds, underOdds: r.underOdds };
    const line = DEFAULT_LINE;
    const summary = summarize(h2h, line);
    const form = forms.get(r.id) ?? { home: { played: 0, won: 0, lost: 0 }, away: { played: 0, won: 0, lost: 0 } };
    const favourite = clearFavourite(odds, summary.aWins, summary.bWins);
    const today = todayH2H(h2h, r.time);
    return {
      h2h,
      match: {
        id: r.id,
        time: r.time.toISOString(),
        league: r.league,
        status: r.status,
        home: { id: r.homeId, name: players.get(r.homeId) ?? "?" },
        away: { id: r.awayId, name: players.get(r.awayId) ?? "?" },
        odds,
        line,
        summary,
        edge: edge(h2h, odds),
        bot: withToday(botPlay(h2h, r.time), favourite, today),
        sweep: sweepPlay(h2h, r.time),
        form,
        today,
        favourite,
      },
    };
  });
}

/** Matches starting from 10 minutes ago to `hours` ahead, soonest first. */
export async function listUpcoming(prisma: PrismaClient, now = new Date(), hours = UPCOMING_HOURS): Promise<TtMatch[]> {
  const rows = await prisma.ttEvent.findMany({
    where: { status: { in: [0, 1] }, time: { gte: new Date(now.getTime() - 10 * 60_000), lte: new Date(now.getTime() + hours * 3_600_000) } },
    orderBy: [{ time: "asc" }, { id: "asc" }],
    select: eventSelect,
    take: UPCOMING_LIMIT,
  });
  return (await toMatches(prisma, rows, now)).map((m) => m.match);
}

/**
 * Any two players, for a match BetsAPI doesn't list (your bookmaker has it):
 * their H2H as if it were an upcoming match at `time` in `league` (guessed
 * from the home player's latest match when not given). Null when either
 * player is unknown.
 */
export async function lookupPair(prisma: PrismaClient, homeId: number, awayId: number, time: Date, league: string | null, now = new Date()): Promise<TtMatchDetail | null> {
  if (homeId === awayId) return null;
  const known = await prisma.ttPlayer.count({ where: { id: { in: [homeId, awayId] } } });
  if (known !== 2) return null;
  const guess = league ? null : await prisma.ttEvent.findFirst({ where: { OR: [{ homeId }, { awayId: homeId }] }, orderBy: { time: "desc" }, select: { league: true } });
  const row: UpcomingRow = { id: -1, time, league: league ?? guess?.league ?? "TT ELITE", status: 0, homeId, awayId, homeOdds: null, awayOdds: null, totalLine: null, overOdds: null, underOdds: null };
  const [m] = await toMatches(prisma, [row], time < now ? time : now);
  return m;
}

/** Stored players whose name fits what's typed ("Minda", "Minda M.", "michal mi"), with the league they last played in. */
export async function searchPlayers(prisma: PrismaClient, q: string): Promise<{ id: number; name: string; league: string | null }[]> {
  const typed = nameKey(q).trim();
  if (typed.length < 2) return [];
  const longest = typed.split(" ").sort((a, b) => b.length - a.length)[0];
  const rows = await prisma.ttPlayer.findMany({ where: { name: { contains: longest, mode: "insensitive" } }, select: { id: true, name: true }, take: 60 });
  // The whole surname first ("Minda" before "Mindak"), then names it only starts.
  const hits = rows
    .map((p) => ({ p, exact: samePlayer(q, p.name) }))
    .filter(({ p, exact }) => exact || nameKey(p.name).includes(` ${typed}`))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || a.p.name.localeCompare(b.p.name))
    .slice(0, 10)
    .map(({ p }) => p);
  if (!hits.length) return [];
  const ids = hits.map((p) => p.id);
  const last = await prisma.$queryRaw<{ pid: number; league: string }[]>`
    SELECT DISTINCT ON (pid) pid, league FROM (
      SELECT "homeId" AS pid, "league", "time" FROM "TtEvent" WHERE "homeId" IN (${Prisma.join(ids)})
      UNION ALL
      SELECT "awayId" AS pid, "league", "time" FROM "TtEvent" WHERE "awayId" IN (${Prisma.join(ids)})
    ) x ORDER BY pid, "time" DESC`;
  const leagues = new Map(last.map((r) => [r.pid, r.league]));
  return hits.map((p) => ({ id: p.id, name: p.name, league: leagues.get(p.id) ?? null }));
}

/** One match with every past meeting of the two players (for the sheet). */
export async function getMatchDetail(prisma: PrismaClient, id: number, now = new Date()): Promise<TtMatchDetail | null> {
  const row = await prisma.ttEvent.findUnique({ where: { id }, select: eventSelect });
  if (!row) return null;
  // A finished match shows the meetings before it; an upcoming one all of them.
  const [m] = await toMatches(prisma, [row], row.status === 3 ? row.time : now);
  return m;
}
