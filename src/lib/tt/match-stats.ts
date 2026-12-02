import type { PrismaClient } from "@/generated/prisma/client";
import { DEFAULT_LINE, summarize } from "./h2h";
import { pairMeetings } from "./queries";

/**
 * O/U stats for a match that has none (added by hand, a past bet, a scanned
 * slip): its two players are found in the BetsAPI matches and their H2H, as it
 * was when the match was played, gives the O/U record and % at the pick's line
 * (74.5 for anything but an over / under).
 */

const ACCENTS: Record<string, string> = { ł: "l", đ: "d", ø: "o", ß: "s", æ: "ae", œ: "oe" };
/** Lower case, no accents, letters and hyphens only, padded with spaces for whole-word matching. */
export function nameKey(name: string): string {
  const plain = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[łđøßæœ]/g, (c) => ACCENTS[c] ?? c);
  return ` ${plain.replace(/[^a-z-]+/g, " ").trim()} `;
}

/** "Slosarczyk P." -> { surname: " slosarczyk ", initial: "p" }; a full name ("Pawel Slosarczyk") keeps its last word as the surname. */
export function stored(name: string): { surname: string; initial: string | null } {
  const raw = name.trim();
  const short = /^(.*\S)\s+(\p{L})\.?(?:-?\p{L}\.)*$/u.exec(raw);
  if (short) return { surname: nameKey(short[1]), initial: nameKey(short[2]).trim() || null };
  const words = nameKey(raw).trim().split(" ").filter(Boolean);
  if (!words.length) return { surname: "  ", initial: null };
  return { surname: ` ${words[words.length - 1]} `, initial: words.length > 1 ? words[0][0] : null };
}

/** Is BetsAPI's "Pawel Slosarczyk" the stored "Slosarczyk P."? (The surname as a whole word; the initial when there is one.) */
export function samePlayer(storedName: string, betsApiName: string): boolean {
  const { surname, initial } = stored(storedName);
  const key = nameKey(betsApiName);
  if (!key.includes(surname)) return false;
  if (!initial) return true;
  const others = key.replace(surname, " ").trim().split(" ").filter(Boolean);
  return others.length === 0 || others.some((w) => w.startsWith(initial));
}

/** The two players' BetsAPI ids (player1 first) and when they played: the closest match within 3 hours, else by name alone. */
export async function findPair(prisma: PrismaClient, player1: string, player2: string, startsAt: Date): Promise<{ p1: number; p2: number; at: Date } | null> {
  const window = 3 * 3_600_000;
  const events = await prisma.ttEvent.findMany({
    where: { time: { gte: new Date(startsAt.getTime() - window), lte: new Date(startsAt.getTime() + window) } },
    select: { time: true, homeId: true, awayId: true },
  });
  if (events.length) {
    const ids = [...new Set(events.flatMap((e) => [e.homeId, e.awayId]))];
    const names = new Map((await prisma.ttPlayer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    const hits = events
      .map((e) => {
        const home = names.get(e.homeId) ?? "";
        const away = names.get(e.awayId) ?? "";
        if (samePlayer(player1, home) && samePlayer(player2, away)) return { p1: e.homeId, p2: e.awayId, at: e.time };
        if (samePlayer(player1, away) && samePlayer(player2, home)) return { p1: e.awayId, p2: e.homeId, at: e.time };
        return null;
      })
      .filter((x): x is { p1: number; p2: number; at: Date } => x !== null)
      .sort((a, b) => Math.abs(a.at.getTime() - startsAt.getTime()) - Math.abs(b.at.getTime() - startsAt.getTime()));
    if (hits.length) return hits[0];
  }
  // Not in BetsAPI's list (yet): each name has to point at exactly one player.
  const only = async (name: string) => {
    const surname = stored(name).surname.trim();
    if (surname.length < 3) return null;
    const found = (await prisma.ttPlayer.findMany({ where: { name: { contains: surname.split(" ").pop()!, mode: "insensitive" } }, select: { id: true, name: true }, take: 50 })).filter((p) => samePlayer(name, p.name));
    return found.length === 1 ? found[0].id : null;
  };
  const [p1, p2] = await Promise.all([only(player1), only(player2)]);
  return p1 && p2 && p1 !== p2 ? { p1, p2, at: startsAt } : null;
}

/** The O/U record ("20/9", overs/unders) and over % at the pick's line, from the H2H before the match; null when there's none. */
export async function h2hStatsFor(
  prisma: PrismaClient,
  m: { player1: string; player2: string; startsAt: Date; selection: string | null; pointsLine: number | null },
): Promise<{ ouStats: string; ouHitRate: number; line: number; meetings: number } | null> {
  const pair = await findPair(prisma, m.player1, m.player2, m.startsAt);
  if (!pair) return null;
  const h2h = await pairMeetings(prisma, pair.p1, pair.p2, pair.at);
  const overUnder = m.selection === "OVER" || m.selection === "UNDER";
  const line = overUnder && m.pointsLine !== null && m.pointsLine > 40 && m.pointsLine < 130 ? m.pointsLine : DEFAULT_LINE;
  const s = summarize(h2h, line);
  if (!s.over.of || s.over.pct === null) return null;
  return { ouStats: `${s.over.n}/${s.over.of - s.over.n}`, ouHitRate: s.over.pct, line, meetings: s.over.of };
}

/** The stats a new match should be saved with: its own, else the H2H's (never throws: a failed lookup just leaves them empty). */
export async function statsOrH2H(
  prisma: PrismaClient,
  m: { player1: string; player2: string; startsAt: Date; selection: string | null; pointsLine: number | null; ouStats: string | null; ouHitRate: number | null },
): Promise<{ ouStats: string | null; ouHitRate: number | null }> {
  if (m.ouStats || m.ouHitRate !== null) return { ouStats: m.ouStats, ouHitRate: m.ouHitRate };
  try {
    const st = await h2hStatsFor(prisma, m);
    return st ? { ouStats: st.ouStats, ouHitRate: st.ouHitRate } : { ouStats: null, ouHitRate: null };
  } catch (err) {
    console.error("[match-stats] H2H lookup failed", err);
    return { ouStats: null, ouHitRate: null };
  }
}
