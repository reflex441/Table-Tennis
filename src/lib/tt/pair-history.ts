import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { HISTORY_DAYS } from "./sync";

/**
 * The finished meetings of the pairs on the Matchups list.
 *
 * Reading every meeting of every listed pair (two years of them, for up to
 * 1,000 matches) is ~10+ MB from the database, and doing that every 5 minutes
 * used up Supabase's free 5 GB of egress a month. A pair's history only
 * changes when the sync saves a result, so a server keeps the meetings it has
 * read in memory and each time reads only:
 *  - every meeting of a pair it hasn't read yet (a new pair on the list),
 *  - the rows of the pairs it has that were saved since its last read.
 */

export type EventRow = {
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

type PairRow = EventRow & { pairLo: number; pairHi: number };

export type Pair = [number, number];

export const pairKey = ([lo, hi]: Pair) => `${lo}:${hi}`;

const pairList = (pairs: Pair[]) => Prisma.join(pairs.map(([lo, hi]) => Prisma.sql`(${lo}, ${hi})`));

const counts = (e: EventRow) => e.status === 3 && e.homeSets !== null;

const newestFirst = (a: EventRow, b: EventRow) => b.time.getTime() - a.time.getTime() || b.id - a.id;

/** Finished meetings (with a result) of each pair, newest first, keyed "lo:hi". */
export async function meetings(prisma: PrismaClient, pairs: Pair[], before: Date): Promise<Map<string, EventRow[]>> {
  const out = new Map<string, EventRow[]>();
  if (!pairs.length) return out;
  const rows = await prisma.$queryRaw<PairRow[]>`
    SELECT "id", "time", "league", "status", "homeId", "awayId", "homeSets", "awaySets", "homePoints", "awayPoints", "pairLo", "pairHi"
      FROM "TtEvent"
     WHERE "status" = 3 AND "homeSets" IS NOT NULL AND "time" < ${before}
       AND ("pairLo", "pairHi") IN (${pairList(pairs)})
     ORDER BY "time" DESC, "id" DESC`;
  for (const r of rows) {
    const key = pairKey([r.pairLo, r.pairHi]);
    const list = out.get(key);
    if (list) list.push(r);
    else out.set(key, [r]);
  }
  return out;
}

/**
 * Rows saved again a little before the last read are read again: the sync
 * stamps a whole run's rows with the time it started, and a run can take
 * about a minute (its lock lasts 50 s) before they're visible.
 */
export const REREAD_MS = 3 * 60_000;

export interface PairHistory {
  /** Finished meetings with a result, newest first, keyed "lo:hi". */
  pairs: Map<string, EventRow[]>;
  /** Server time (ms) the last read started; null before the first. */
  readAt: number | null;
}

export const newPairHistory = (): PairHistory => ({ pairs: new Map(), readAt: null });

/**
 * The same as `meetings(prisma, pairs, before)`, from `history` plus what
 * changed since its last read. Only the pairs asked for are kept afterwards.
 */
export async function historyMeetings(prisma: PrismaClient, history: PairHistory, pairs: Pair[], before: Date, nowMs = Date.now()): Promise<Map<string, EventRow[]>> {
  const unique = [...new Map(pairs.map((p) => [pairKey(p), p])).values()];
  const known = unique.filter((p) => history.pairs.has(pairKey(p)));
  const fresh = unique.filter((p) => !history.pairs.has(pairKey(p)));

  if (known.length && history.readAt !== null) {
    const since = new Date(history.readAt - REREAD_MS);
    // Any status, so a result that stops counting (corrected, cancelled) is taken out.
    const changed = await prisma.$queryRaw<PairRow[]>`
      SELECT "id", "time", "league", "status", "homeId", "awayId", "homeSets", "awaySets", "homePoints", "awayPoints", "pairLo", "pairHi"
        FROM "TtEvent"
       WHERE "updatedAt" >= ${since} AND "time" < ${before}
         AND ("pairLo", "pairHi") IN (${pairList(known)})`;
    const touched = new Set<string>();
    for (const r of changed) {
      const key = pairKey([r.pairLo, r.pairHi]);
      const list = history.pairs.get(key);
      if (!list) continue;
      const at = list.findIndex((e) => e.id === r.id);
      if (at >= 0) list.splice(at, 1);
      if (counts(r)) list.push(r);
      touched.add(key);
    }
    for (const key of touched) history.pairs.get(key)!.sort(newestFirst);
  }

  if (fresh.length) {
    const got = await meetings(prisma, fresh, before);
    for (const p of fresh) history.pairs.set(pairKey(p), got.get(pairKey(p)) ?? []);
  }
  history.readAt = nowMs;

  const wanted = new Set(unique.map(pairKey));
  for (const key of [...history.pairs.keys()]) if (!wanted.has(key)) history.pairs.delete(key);

  // Matches past two years are deleted by the sync (hourly): leave them out here too.
  const oldest = before.getTime() - (HISTORY_DAYS + 2) * 86_400_000;
  const out = new Map<string, EventRow[]>();
  for (const [key, list] of history.pairs) {
    while (list.length && list[list.length - 1].time.getTime() < oldest) list.pop();
    out.set(
      key,
      list.filter((e) => e.time < before),
    );
  }
  return out;
}
