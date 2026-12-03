import type { PrismaClient } from "@/generated/prisma/client";
import { h2hStatsFor } from "./match-stats";

/**
 * Fills the O/U stats of every match that has none from the two players' H2H
 * as it was when the match started (only games before its start count), a
 * batch at a time so no request runs long. Matches that already have stats
 * (from a screenshot) are left alone, but the H2H is worked out for them too
 * and compared, so you can see how close the filled-in numbers are to the ones
 * the screenshots showed.
 */

export interface FillBatch {
  /** Matches looked at in this batch. */
  checked: number;
  filled: number;
  /** No stats and no H2H found: a name that fits no BetsAPI player, a game it doesn't list, or before its history. */
  noH2H: number;
  /** Had an O/U % from a screenshot: the H2H's % minus the screenshot's, one per match the H2H was found for. */
  diffs: number[];
  /** Pass back as `after` for the next batch; null when done. */
  next: string | null;
  /** All your matches (first batch only). */
  total?: number;
}

export const FILL_BATCH = 25;

export async function fillMissingStats(prisma: PrismaClient, userId: string, after: string | null, limit = FILL_BATCH): Promise<FillBatch> {
  const rows = await prisma.match.findMany({
    where: { userId, ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: "asc" },
    take: limit,
    select: { id: true, player1: true, player2: true, startsAt: true, copiedFromUserId: true, _count: { select: { sources: true } }, statistics: { select: { selection: true, pointsLine: true, ouStats: true, ouHitRate: true } } },
  });
  const out: FillBatch = { checked: rows.length, filled: 0, noH2H: 0, diffs: [], next: rows.length === limit ? rows[rows.length - 1].id : null };
  if (!after) out.total = await prisma.match.count({ where: { userId } });
  for (const m of rows) {
    const s = m.statistics;
    const has = Boolean(s?.ouStats) || (s?.ouHitRate ?? null) !== null;
    let st: Awaited<ReturnType<typeof h2hStatsFor>> = null;
    try {
      st = await h2hStatsFor(prisma, { player1: m.player1, player2: m.player2, startsAt: m.startsAt, selection: s?.selection ?? null, pointsLine: s?.pointsLine ?? null });
    } catch (err) {
      console.error("[fill-stats] H2H lookup failed", err);
    }
    if (has) {
      // Compared only with stats read from a screenshot (yours, or the tailed account's): not ones filled in from the H2H before.
      const fromScreenshot = m._count.sources > 0 || m.copiedFromUserId !== null;
      if (st && fromScreenshot && s?.ouHitRate !== null && s?.ouHitRate !== undefined) out.diffs.push(Math.round(st.ouHitRate - s.ouHitRate));
      continue;
    }
    if (!st) {
      out.noH2H++;
      continue;
    }
    const data = { ouStats: st.ouStats, ouHitRate: st.ouHitRate };
    await prisma.match.update({ where: { id: m.id }, data: { statistics: { upsert: { create: data, update: data } } } });
    out.filled++;
  }
  return out;
}
