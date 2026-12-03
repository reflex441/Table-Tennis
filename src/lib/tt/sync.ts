import { DateTime } from "luxon";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { COMPETITIONS, type Competition } from "@/lib/leagues";
import { MAX_PAGE, PER_PAGE, createBetsApi, followedLeague, needsSetScores, parseEvent, unknownEvent, type BetsApi, type ParsedEvent } from "./betsapi";

/**
 * Keeps a copy of TT Cup, TT Elite and Czech Liga Pro matches from BetsAPI, so
 * opening a match's H2H costs no API requests. Runs from the alarm checker
 * (every minute) within a request and time budget:
 *  - upcoming matches every 5 minutes, new results every 10,
 *  - pre-match odds of the next few hours' matches every 10 minutes,
 *  - the history, day by day backwards (several pages at once), until two years are stored,
 *  - hourly: matches older than two years are deleted.
 * About 360 requests an hour once the history is in (BetsAPI allows 3600).
 */

export const HISTORY_DAYS = 730;
const UPCOMING_EVERY_MS = 5 * 60_000;
const RESULTS_EVERY_MS = 10 * 60_000;
const ODDS_EVERY_MS = 10 * 60_000;
/** Looked up again every hour, so a new league id (BetsAPI sometimes adds one) is followed the same hour. */
const LEAGUES_EVERY_MS = 3_600_000;
const PRUNE_EVERY_MS = 3_600_000;
/** Odds are read for matches starting within this long. */
const ODDS_AHEAD_MS = 4 * 3_600_000;
/** Below this many requests left this hour, the history waits (the live parts need about 360 an hour). */
const KEEP_FOR_LIVE = 400;
/** History pages read at the same time. */
const PARALLEL = 8;
/** Pages of all table tennis's upcoming matches read when looking for the league ids (50 a page). */
const LEAGUE_PAGES = 40;

interface LeagueRef {
  id: number;
  league: Competition;
}

/** A table tennis league BetsAPI listed upcoming matches for (followed or not). */
export interface LeagueSeen {
  id: number;
  name: string;
  /** Its upcoming matches among the ones read. */
  upcoming: number;
  /** The league it's followed as, or null. */
  follows: Competition | null;
}

interface Backfill {
  /** The day being read (YYYYMMDD, UTC), going backwards. */
  day: string;
  /** Per league id: the next page of this day to read (missing = 1; 0 = the league's day is read). */
  next: Record<string, number>;
  /** Per league id: how many matches the day has (known once its first page is read). */
  totals: Record<string, number>;
  done: boolean;
}

export interface SyncReport {
  skipped?: string;
  requests: number;
  stored: number;
  backfillDay?: string;
  error?: string;
}

const utcDay = (d: Date) => DateTime.fromJSDate(d, { zone: "utc" }).toFormat("yyyyMMdd");
const dayBefore = (day: string) => DateTime.fromFormat(day, "yyyyMMdd", { zone: "utc" }).minus({ days: 1 }).toFormat("yyyyMMdd");

async function getState(prisma: PrismaClient, key: string): Promise<string | null> {
  return (await prisma.ttSync.findUnique({ where: { key } }))?.value ?? null;
}
async function setState(prisma: PrismaClient, key: string, value: string): Promise<void> {
  await prisma.ttSync.upsert({ where: { key }, create: { key, value }, update: { value } });
}
const due = async (prisma: PrismaClient, key: string, everyMs: number, now: Date) => {
  const last = await getState(prisma, key);
  return !last || now.getTime() - Date.parse(last) >= everyMs;
};

/** One sync at a time across every server instance: a lease that runs out by itself. */
async function takeLock(prisma: PrismaClient, now: Date, ms: number): Promise<boolean> {
  const until = new Date(now.getTime() + ms).toISOString();
  const rows = await prisma.$queryRaw<{ key: string }[]>`
    INSERT INTO "TtSync" ("key", "value", "updatedAt") VALUES ('lock', ${until}, ${now})
    ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt"
    WHERE "TtSync"."value" < ${now.toISOString()}
    RETURNING "key"`;
  return rows.length > 0;
}
const releaseLock = (prisma: PrismaClient) => prisma.ttSync.updateMany({ where: { key: "lock" }, data: { value: new Date(0).toISOString() } });

/** Save matches (and their players); set scores already stored are kept when a list has none. */
export async function storeEvents(prisma: PrismaClient, events: ParsedEvent[], now = new Date()): Promise<number> {
  const unique = [...new Map(events.map((e) => [e.id, e])).values()];
  if (!unique.length) return 0;
  const players = [...new Map(unique.flatMap((e) => [e.home, e.away]).map((p) => [p.id, p])).values()];
  await prisma.$executeRaw`
    INSERT INTO "TtPlayer" ("id", "name", "updatedAt")
    VALUES ${Prisma.join(players.map((p) => Prisma.sql`(${p.id}, ${p.name}, ${now})`))}
    ON CONFLICT ("id") DO UPDATE SET "name" = EXCLUDED."name", "updatedAt" = EXCLUDED."updatedAt"
    WHERE "TtPlayer"."name" <> EXCLUDED."name"`;
  const rows = unique.map(
    (e) => Prisma.sql`(${e.id}, ${e.leagueId}, ${e.league}, ${e.time}, ${e.status}, ${e.home.id}, ${e.away.id}, ${Math.min(e.home.id, e.away.id)}, ${Math.max(e.home.id, e.away.id)},
      ${e.homeSets}, ${e.awaySets}, ${e.homePoints}::smallint[], ${e.awayPoints}::smallint[], ${now})`,
  );
  await prisma.$executeRaw`
    INSERT INTO "TtEvent" ("id", "leagueId", "league", "time", "status", "homeId", "awayId", "pairLo", "pairHi", "homeSets", "awaySets", "homePoints", "awayPoints", "updatedAt")
    VALUES ${Prisma.join(rows)}
    ON CONFLICT ("id") DO UPDATE SET
      "leagueId" = EXCLUDED."leagueId", "league" = EXCLUDED."league", "time" = EXCLUDED."time", "status" = EXCLUDED."status",
      "homeId" = EXCLUDED."homeId", "awayId" = EXCLUDED."awayId", "pairLo" = EXCLUDED."pairLo", "pairHi" = EXCLUDED."pairHi",
      "homeSets" = COALESCE(EXCLUDED."homeSets", "TtEvent"."homeSets"), "awaySets" = COALESCE(EXCLUDED."awaySets", "TtEvent"."awaySets"),
      "homePoints" = CASE WHEN cardinality(EXCLUDED."homePoints") > 0 THEN EXCLUDED."homePoints" ELSE "TtEvent"."homePoints" END,
      "awayPoints" = CASE WHEN cardinality(EXCLUDED."awayPoints") > 0 THEN EXCLUDED."awayPoints" ELSE "TtEvent"."awayPoints" END,
      "updatedAt" = EXCLUDED."updatedAt"`;
  return unique.length;
}

/** Run one sync pass. Injected `api` and `now` are for tests. */
export async function syncTableTennis(
  prisma: PrismaClient,
  opts: { api?: BetsApi | null; now?: Date; maxRequests?: number; budgetMs?: number } = {},
): Promise<SyncReport> {
  const api = opts.api === undefined ? createBetsApi() : opts.api;
  if (!api) return { skipped: "BETSAPI_TOKEN is not set", requests: 0, stored: 0 };
  const now = opts.now ?? new Date();
  const started = Date.now();
  // Up to 90 a minute: with the live parts that's most of BetsAPI's 3600 an hour while the history loads,
  // and the history stops at KEEP_FOR_LIVE so the live parts always have enough.
  const maxRequests = opts.maxRequests ?? 90;
  // Leaves room in the cron call (60 s) for the alarms and the NBA results.
  const budgetMs = opts.budgetMs ?? 20_000;
  if (!(await takeLock(prisma, now, budgetMs + 30_000))) return { skipped: "another sync is running", requests: 0, stored: 0 };

  const report: SyncReport = { requests: 0, stored: 0 };
  const startUsed = api.used();
  const room = (reserve = 0) => api.used() - startUsed < maxRequests - reserve && Date.now() - started < budgetMs;
  const requestsLeft = () => (Date.now() - started < budgetMs ? maxRequests - (api.used() - startUsed) : 0);
  const store = async (raw: unknown[]) => {
    const events = raw.map(parseEvent).filter((e): e is ParsedEvent => e !== null);
    // Finished matches listed without their set points: read them from the event view (10 at a time).
    const missing = events.filter(needsSetScores);
    for (let i = 0; i < missing.length && room(); i += 10) {
      const ids = missing.slice(i, i + 10).map((e) => e.id);
      let raw: unknown[] = [];
      try {
        raw = await api.view(ids);
      } catch (err) {
        if (!unknownEvent(err)) throw err;
        // One of the ten isn't taken any more: one at a time, skipping that one (it's stored without set points).
        for (const id of ids) {
          if (!room()) break;
          try {
            raw.push(...(await api.view([id])));
          } catch (e) {
            if (!unknownEvent(e)) throw e;
          }
        }
      }
      const viewed = raw.map(parseEvent).filter((e): e is ParsedEvent => e !== null);
      for (const v of viewed) {
        const at = events.findIndex((e) => e.id === v.id);
        if (at >= 0) events[at] = v;
      }
    }
    report.stored += await storeEvents(prisma, events, now);
  };
  /** Every page of one list (stops early when out of room; returns the next page to read, or null when done). */
  const readAll = async (kind: "upcoming" | "ended", params: { leagueId?: number; day?: string }, fromPage = 1, reserve = 0): Promise<number | null> => {
    for (let page = fromPage; page <= MAX_PAGE; page++) {
      if (!room(reserve)) return page;
      const { results, total } = await api.events(kind, { ...params, page });
      await store(results);
      if (results.length < PER_PAGE || page * PER_PAGE >= total) return null;
    }
    return null;
  };

  try {
    const leagues = await ensureLeagues(prisma, api, now);
    if (!leagues.length) {
      report.error = "None of TT Cup, TT Elite or Czech Liga Pro were found on BetsAPI yet.";
    } else {
      if (await due(prisma, "upcomingAt", UPCOMING_EVERY_MS, now)) {
        for (const l of leagues) await readAll("upcoming", { leagueId: l.id });
        await setState(prisma, "upcomingAt", now.toISOString());
      }
      if (room() && (await due(prisma, "resultsAt", RESULTS_EVERY_MS, now))) {
        const today = utcDay(now);
        for (const day of [today, dayBefore(today)]) for (const l of leagues) await readAll("ended", { leagueId: l.id, day });
        await setState(prisma, "resultsAt", now.toISOString());
      }
      if (room() && (await due(prisma, "oddsAt", ODDS_EVERY_MS, now))) {
        await refreshOdds(prisma, api, now, room);
        await setState(prisma, "oddsAt", now.toISOString());
      }
      report.backfillDay = await backfill(prisma, api, leagues, now, store, () => ((api.remaining() ?? Infinity) >= KEEP_FOR_LIVE ? requestsLeft() : 0));
      if (await due(prisma, "pruneAt", PRUNE_EVERY_MS, now)) {
        await prune(prisma, now);
        await setState(prisma, "pruneAt", now.toISOString());
      }
    }
    await setState(prisma, "error", report.error ?? "");
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err);
    await setState(prisma, "error", report.error.slice(0, 300)).catch(() => {});
  } finally {
    report.requests = api.used() - startUsed;
    await setState(prisma, "lastRunAt", now.toISOString()).catch(() => {});
    await releaseLock(prisma).catch(() => {});
  }
  return report;
}

/**
 * The BetsAPI league ids of TT Cup, TT Elite and Czech Liga Pro: from
 * BETSAPI_LEAGUE_IDS when set, else found in the upcoming matches of all
 * table tennis (these leagues play all day), every hour. Leagues found before
 * are kept.
 */
async function ensureLeagues(prisma: PrismaClient, api: BetsApi, now: Date): Promise<LeagueRef[]> {
  const stored = parseLeagues(await getState(prisma, "leagues"));
  const fixed = (process.env.BETSAPI_LEAGUE_IDS ?? "")
    .split(",")
    .map((s) => s.trim().split(":"))
    .flatMap(([id, name]): LeagueRef[] => {
      const league = (COMPETITIONS as readonly string[]).includes((name ?? "").toUpperCase()) ? (name.toUpperCase() as Competition) : null;
      return Number(id) > 0 && league ? [{ id: Number(id), league }] : [];
    });
  if (fixed.length) return fixed;
  if (stored.length && !(await due(prisma, "leaguesAt", LEAGUES_EVERY_MS, now))) return stored;
  const found = new Map(stored.map((l) => [l.id, l]));
  // Every league seen (followed or not), so the Matchups page can show what BetsAPI lists.
  const seen = new Map<number, LeagueSeen>();
  const take = (results: unknown[]) => {
    for (const r of results) {
      const lg = (r as { league?: { id?: unknown; name?: unknown } })?.league;
      const name = typeof lg?.name === "string" ? lg.name.trim() : "";
      const id = Number(lg?.id);
      if (!name || !Number.isSafeInteger(id) || id <= 0) continue;
      const league = followedLeague(name);
      const s = seen.get(id) ?? { id, name, upcoming: 0, follows: league };
      s.upcoming++;
      seen.set(id, s);
      if (league) found.set(id, { id, league });
    }
  };
  // Up to 2,000 of the soonest matches: a league with few matches (a second TT Elite hall, say) is still found.
  const first = await api.events("upcoming", { page: 1 });
  take(first.results);
  const pages = first.results.length < PER_PAGE ? 1 : Math.min(LEAGUE_PAGES, Math.ceil(first.total / PER_PAGE));
  // At most ~12 s of it, so a slow BetsAPI can't hold up the rest of the minute's sync.
  const until = Date.now() + 12_000;
  for (let page = 2; page <= pages && Date.now() < until; page += PARALLEL) {
    const batch = Array.from({ length: Math.min(PARALLEL, pages - page + 1) }, (_, i) => page + i);
    const got = await Promise.allSettled(batch.map((p) => api.events("upcoming", { page: p })));
    for (const g of got) if (g.status === "fulfilled") take(g.value.results);
  }
  const leagues = [...found.values()].sort((a, b) => a.id - b.id);
  await setState(prisma, "leagues", JSON.stringify(leagues));
  await setState(prisma, "leaguesSeen", JSON.stringify([...seen.values()].sort((a, b) => b.upcoming - a.upcoming).slice(0, 80)));
  await setState(prisma, "leaguesAt", now.toISOString());
  return leagues;
}

function parseSeen(json: string | null): LeagueSeen[] {
  try {
    const list = JSON.parse(json ?? "[]") as LeagueSeen[];
    return Array.isArray(list) ? list.filter((l) => Number(l?.id) > 0 && typeof l.name === "string") : [];
  } catch {
    return [];
  }
}

function parseLeagues(json: string | null): LeagueRef[] {
  try {
    const list = JSON.parse(json ?? "[]") as LeagueRef[];
    return Array.isArray(list) ? list.filter((l) => Number(l?.id) > 0 && (COMPETITIONS as readonly string[]).includes(l.league)) : [];
  } catch {
    return [];
  }
}

/** Pre-match odds for the matches starting in the next few hours (not checked in the last 10 minutes). */
async function refreshOdds(prisma: PrismaClient, api: BetsApi, now: Date, room: () => boolean) {
  const soon = await prisma.ttEvent.findMany({
    where: {
      status: 0,
      time: { gt: now, lte: new Date(now.getTime() + ODDS_AHEAD_MS) },
      OR: [{ oddsAt: null }, { oddsAt: { lt: new Date(now.getTime() - ODDS_EVERY_MS + 30_000) } }],
    },
    orderBy: { time: "asc" },
    select: { id: true },
    take: 40,
  });
  for (const { id } of soon) {
    if (!room()) break;
    try {
      const o = await api.odds(id);
      await prisma.ttEvent.update({ where: { id }, data: { ...o, oddsAt: now } });
    } catch (err) {
      if (!unknownEvent(err)) throw err;
      // BetsAPI doesn't take this match's id any more: checked, so it isn't asked again every minute.
      await prisma.ttEvent.update({ where: { id }, data: { oddsAt: now } });
    }
  }
}

/**
 * Read the history backwards a day at a time until two years are stored. A
 * day's pages are read several at a time (all leagues together; once a
 * league's first page says how many matches the day has, the rest of its
 * pages at once) and saved together in one write. Returns the day reached.
 */
async function backfill(
  prisma: PrismaClient,
  api: BetsApi,
  leagues: LeagueRef[],
  now: Date,
  store: (raw: unknown[]) => Promise<void>,
  /** Requests this run may still make for the history (0 = stop). */
  allowance: () => number,
): Promise<string> {
  const oldest = utcDay(new Date(now.getTime() - HISTORY_DAYS * 86_400_000));
  const fresh = (day: string): Backfill => ({ day, next: {}, totals: {}, done: false });
  let state: Backfill;
  try {
    state = JSON.parse((await getState(prisma, "backfill")) ?? "") as Backfill;
    if (!/^\d{8}$/.test(state.day)) throw new Error("no state");
    // Saved by the earlier one-page-at-a-time version: read that day again.
    if (!state.next || !state.totals) state = { ...fresh(state.day), done: Boolean(state.done) };
  } catch {
    // Start the day before yesterday: today and yesterday are kept fresh by the results refresh.
    state = fresh(dayBefore(dayBefore(utcDay(now))));
  }
  const lastPage = (id: number) => Math.min(MAX_PAGE, Math.max(1, Math.ceil((state.totals[id] ?? 0) / PER_PAGE)));
  while (!state.done) {
    if (state.day < oldest) {
      state.done = true;
      break;
    }
    const pending = leagues.filter((l) => (state.next[l.id] ?? 1) !== 0);
    if (!pending.length) {
      state = fresh(dayBefore(state.day));
      continue;
    }
    // Keep a few requests for set scores read from the event view.
    const left = allowance() - 3;
    if (left <= 0) break;
    // Leagues whose day size is known: every page left; the others: their first page.
    const wanted = pending.flatMap((l) => {
      const from = state.next[l.id] ?? 1;
      const to = state.totals[l.id] === undefined ? from : lastPage(l.id);
      return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => ({ league: l, page: from + i }));
    });
    const batch = wanted.slice(0, left);
    const raw: unknown[] = [];
    const arrived = new Set<number>();
    let failure: unknown = null;
    for (let i = 0; i < batch.length && !failure; i += PARALLEL) {
      // Out of time: keep what's in and stop.
      if (i > 0 && allowance() <= 0) break;
      const chunk = batch.slice(i, i + PARALLEL);
      // One slow or failed page doesn't throw away the others.
      const pages = await Promise.allSettled(chunk.map((r) => api.events("ended", { leagueId: r.league.id, day: state.day, page: r.page })));
      pages.forEach((p, j) => {
        if (p.status === "rejected") {
          failure ??= p.reason;
          return;
        }
        raw.push(...p.value.results);
        state.totals[chunk[j].league.id] = p.value.total;
        arrived.add(i + j);
      });
    }
    // One write for the whole batch (parallel writes of the same players could deadlock).
    if (raw.length) await store(raw);
    for (const l of pending) {
      // A league's pages go in order: move past the ones that arrived, up to the first that didn't (read again next time).
      const from = state.next[l.id] ?? 1;
      let next = from;
      for (const [k, r] of batch.entries()) {
        if (r.league.id !== l.id) continue;
        if (!arrived.has(k)) break;
        next = r.page + 1;
      }
      if (next !== from) state.next[l.id] = next > lastPage(l.id) ? 0 : next;
    }
    // Saved after every batch, so a later failure loses nothing.
    await setState(prisma, "backfill", JSON.stringify(state));
    if (failure) throw failure;
  }
  await setState(prisma, "backfill", JSON.stringify(state));
  return state.day;
}

/** Matches older than two years, and upcoming ones that never got a result. */
async function prune(prisma: PrismaClient, now: Date) {
  await prisma.ttEvent.deleteMany({
    where: {
      OR: [{ time: { lt: new Date(now.getTime() - (HISTORY_DAYS + 2) * 86_400_000) } }, { status: { in: [0, 1] }, time: { lt: new Date(now.getTime() - 2 * 86_400_000) } }],
    },
  });
}

export interface SyncStatus {
  configured: boolean;
  leagues: LeagueRef[];
  /** Every table tennis league BetsAPI listed at the last check, most upcoming matches first. */
  leaguesSeen: LeagueSeen[];
  /** How many of the two years of history are stored so far (0-1). */
  historyProgress: number;
  historyDone: boolean;
  matches: number;
  lastRunAt: string | null;
  error: string | null;
}

/** For the H2H page and Settings → Server status. */
export async function syncStatus(prisma: PrismaClient, now = new Date()): Promise<SyncStatus> {
  const rows = await prisma.ttSync.findMany({ where: { key: { in: ["leagues", "leaguesSeen", "backfill", "lastRunAt", "error"] } } });
  const get = (k: string) => rows.find((r) => r.key === k)?.value ?? null;
  let progress = 0;
  let done = false;
  try {
    const b = JSON.parse(get("backfill") ?? "") as Backfill;
    done = Boolean(b.done);
    const days = DateTime.fromJSDate(now, { zone: "utc" }).diff(DateTime.fromFormat(b.day, "yyyyMMdd", { zone: "utc" }), "days").days;
    progress = done ? 1 : Math.max(0, Math.min(1, days / HISTORY_DAYS));
  } catch {
    /* not started */
  }
  const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM "TtEvent"`;
  return {
    configured: Boolean(process.env.BETSAPI_TOKEN?.trim()),
    leagues: parseLeagues(get("leagues")),
    leaguesSeen: parseSeen(get("leaguesSeen")),
    historyProgress: Math.round(progress * 1000) / 1000,
    historyDone: done,
    matches: n,
    lastRunAt: get("lastRunAt"),
    error: get("error") || null,
  };
}

const state = globalThis as unknown as { __ttLastTtSync?: number };

/** At most once a minute per server instance (called from the alarm checker). */
export async function syncTableTennisIfDue(prisma: PrismaClient, now = new Date()): Promise<void> {
  if (!process.env.BETSAPI_TOKEN?.trim()) return;
  if (now.getTime() - (state.__ttLastTtSync ?? 0) < 55_000) return;
  state.__ttLastTtSync = now.getTime();
  try {
    const r = await syncTableTennis(prisma, { now });
    if (r.stored || r.error) console.log(`[betsapi] ${r.requests} request(s), ${r.stored} match(es) saved${r.backfillDay ? `, history back to ${r.backfillDay}` : ""}${r.error ? ` - ${r.error}` : ""}`);
  } catch (err) {
    console.error("[betsapi] sync failed", err);
  }
}
