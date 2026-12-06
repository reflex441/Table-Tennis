import type { PrismaClient } from "@/generated/prisma/client";
import { canBeBot, playTypeFor, type Selection } from "@/lib/selection";
import { ServiceError } from "@/lib/alarms/service-error";

/**
 * The Reflex Pong label is gone: plays that had it are sorted into Bot or
 * Personal by hand, once. Each pick is listed (a split bet's picks one by one)
 * with a suggestion from its pick, and nothing changes until you confirm.
 * A sorted match loses the old label, so it drops off the list.
 */

type PlayType = "BOT" | "PERSONAL";

export interface ReflexRow {
  matchId: string;
  /** The pick of a split bet (0-based); null for the whole match. */
  leg: number | null;
  player1: string;
  player2: string;
  competition: string | null;
  startsAt: string;
  selection: Selection | null;
  pointsLine: number | null;
  /** Units; null when no bet is recorded yet (an upcoming alarm). */
  stake: number | null;
  odds: number | null;
  result: "PENDING" | "WON" | "LOST" | "VOID" | null;
  profit: number | null;
  /** What it counts as now. */
  playType: PlayType;
  /** Over / Under: bot; anything else: personal. */
  suggested: PlayType;
  /** Only match Over / Under picks can be bot plays. */
  canBeBot: boolean;
}

const suggest = (s: Selection | null): PlayType => (s === "OVER" || s === "UNDER" ? "BOT" : "PERSONAL");

/** Your plays that still have the Reflex Pong label, newest first. */
export async function listReflexPong(prisma: PrismaClient, userId: string): Promise<ReflexRow[]> {
  const matches = await prisma.match.findMany({
    where: { userId, reflexPong: true },
    orderBy: { startsAt: "desc" },
    include: { statistics: { select: { selection: true, pointsLine: true } }, bet: { include: { legs: { orderBy: { position: "asc" } } } } },
  });
  return matches.flatMap((m): ReflexRow[] => {
    const selection = (m.statistics?.selection as Selection | null) ?? null;
    const base = {
      matchId: m.id,
      player1: m.player1,
      player2: m.player2,
      competition: m.competition,
      startsAt: m.startsAt.toISOString(),
      pointsLine: m.statistics?.pointsLine ?? null,
    };
    const legs = m.bet?.legs ?? [];
    if (!legs.length) {
      return [
        {
          ...base,
          leg: null,
          selection,
          stake: m.bet?.stake ?? m.stakeUnits ?? null,
          odds: m.bet?.odds ?? m.odds ?? null,
          result: (m.bet?.result as ReflexRow["result"]) ?? null,
          profit: m.bet?.profit ?? null,
          playType: m.playType as PlayType,
          suggested: suggest(selection),
          canBeBot: canBeBot(selection),
        },
      ];
    }
    return legs.map((l) => {
      const sel = l.selection as Selection;
      return {
        ...base,
        leg: l.position,
        selection: sel,
        pointsLine: sel === selection ? base.pointsLine : null,
        stake: l.stake,
        odds: l.odds,
        result: l.result as ReflexRow["result"],
        profit: l.profit,
        playType: ((l.playType as PlayType | null) ?? m.playType) as PlayType,
        suggested: suggest(sel),
        canBeBot: canBeBot(sel),
      };
    });
  });
}

export interface ReflexChoice {
  matchId: string;
  leg: number | null;
  playType: PlayType;
}

/**
 * Sets each chosen pick to Bot or Personal (a sweep or other non Over / Under
 * pick stays Personal) and takes the old label off those matches. Every pick of
 * a match must be chosen together, so a split bet is never half sorted.
 */
export async function sortReflexPong(prisma: PrismaClient, userId: string, choices: ReflexChoice[]): Promise<{ sorted: number; bot: number; personal: number }> {
  const byMatch = new Map<string, ReflexChoice[]>();
  for (const c of choices) byMatch.set(c.matchId, [...(byMatch.get(c.matchId) ?? []), c]);
  const matches = await prisma.match.findMany({
    where: { userId, reflexPong: true, id: { in: [...byMatch.keys()] } },
    include: { statistics: { select: { selection: true } }, bet: { include: { legs: { orderBy: { position: "asc" } } } } },
  });
  if (matches.length !== byMatch.size) throw new ServiceError("Some of those plays aren't Reflex Pong plays of yours any more. Load the list again.", 409, "stale");

  let bot = 0;
  let personal = 0;
  await prisma.$transaction(async (tx) => {
    for (const m of matches) {
      const picked = byMatch.get(m.id)!;
      const legs = m.bet?.legs ?? [];
      if (!legs.length) {
        const c = picked.find((p) => p.leg === null);
        if (!c || picked.length !== 1) throw new ServiceError(`Choose Bot or Personal for ${m.player1} vs ${m.player2}.`, 422, "incomplete");
        const playType = playTypeFor(m.statistics?.selection as Selection | null, c.playType);
        await tx.match.update({ where: { id: m.id }, data: { playType, reflexPong: false } });
        if (playType === "BOT") bot++;
        else personal++;
        continue;
      }
      if (picked.length !== legs.length || legs.some((l) => !picked.some((p) => p.leg === l.position))) {
        throw new ServiceError(`Choose Bot or Personal for every pick of ${m.player1} vs ${m.player2}.`, 422, "incomplete");
      }
      const types = legs.map((l) => playTypeFor(l.selection as Selection, picked.find((p) => p.leg === l.position)!.playType));
      for (const [i, l] of legs.entries()) await tx.betLeg.update({ where: { id: l.id }, data: { playType: types[i] } });
      for (const t of types) {
        if (t === "BOT") bot++;
        else personal++;
      }
      // The match itself: bot if any pick is (its own pick decides when it has one of the legs).
      const own = legs.findIndex((l) => l.selection === m.statistics?.selection);
      const matchType = own >= 0 ? types[own] : types.includes("BOT") ? "BOT" : "PERSONAL";
      await tx.match.update({ where: { id: m.id }, data: { playType: matchType, reflexPong: false } });
    }
  });
  return { sorted: matches.length, bot, personal };
}
