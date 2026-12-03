import type { PrismaClient } from "@/generated/prisma/client";
import { nameKey, stored } from "@/lib/tt/names";
import { normalizeName } from "./dedupe";
import { shortPlayerName } from "./player-names";
import { updateMatch } from "@/lib/alarms/service";
import { ServiceError } from "@/lib/alarms/service-error";

/**
 * Player names typed in or read from screenshots are sometimes wrong ("Cesraz M."
 * for "Cesarz M."), and then the game gets no H2H, stats or bot check. This finds
 * the names in your matches that fit no BetsAPI player and suggests the closest
 * real ones; you choose which to apply (applyNameFixes).
 */

export interface NameSuggestion {
  /** "Cesarz M.", the way names are stored. */
  name: string;
  /** Games BetsAPI has between this player and the opponents in your matches with the wrong name. */
  meetings: number;
}

export interface NameIssue {
  /** The name as saved (its most used spelling). */
  name: string;
  /** Your matches with it. */
  matches: number;
  /** The opponents in those matches. */
  opponents: string[];
  /** Best first; empty when nothing is close. */
  suggestions: NameSuggestion[];
}

/** Edits (insert, delete, change, swap two letters next to each other) from one word to another. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** How far a surname may be from the real one: 1 letter up to 5 letters, 2 up to 9, else 3. */
const allowed = (surname: string) => (surname.length <= 5 ? 1 : surname.length <= 9 ? 2 : 3);

interface Known {
  id: number;
  /** nameKey of BetsAPI's name ("pawel slosarczyk"). */
  key: string;
  /** "Slosarczyk P." */
  short: string;
  surname: string;
  initial: string | null;
}

type Saved = ReturnType<typeof stored>;

/** samePlayer, with the BetsAPI name's key worked out once. */
function fits(s: Saved, k: Known): boolean {
  if (!k.key.includes(s.surname)) return false;
  if (!s.initial) return true;
  const others = k.key.replace(s.surname, " ").trim().split(" ").filter(Boolean);
  return others.length === 0 || others.some((w) => w.startsWith(s.initial!));
}

async function knownPlayers(prisma: PrismaClient): Promise<{ all: Known[]; byWord: Map<string, Known[]> }> {
  const rows = await prisma.ttPlayer.findMany({ select: { id: true, name: true } });
  const all = rows.map((p) => {
    const short = shortPlayerName(p.name);
    const s = stored(short);
    return { id: p.id, key: nameKey(p.name), short, surname: s.surname.trim(), initial: s.initial };
  });
  const byWord = new Map<string, Known[]>();
  for (const k of all) for (const w of new Set(k.key.trim().split(" "))) byWord.set(w, [...(byWord.get(w) ?? []), k]);
  return { all, byWord };
}

/** BetsAPI players a saved name stands for (none when it's misspelt). */
function lookup(name: string, byWord: Map<string, Known[]>): Known[] {
  const s = stored(name);
  const first = s.surname.trim().split(" ")[0];
  return first ? (byWord.get(first) ?? []).filter((k) => fits(s, k)) : [];
}

const rank = (i: NameIssue) => (i.suggestions[0]?.meetings ? 2 : i.suggestions.length ? 1 : 0);

/** Names in your matches that fit no BetsAPI player, most used first, with the closest real names. */
export async function checkNames(prisma: PrismaClient, userId: string): Promise<{ checked: number; issues: NameIssue[] }> {
  const [matches, known] = await Promise.all([
    prisma.match.findMany({ where: { userId }, select: { player1: true, player2: true } }),
    knownPlayers(prisma),
  ]);
  if (!known.all.length) return { checked: 0, issues: [] };

  // Each saved name (spellings that only differ in case or dots are one), with its opponents.
  const names = new Map<string, { spellings: Map<string, number>; matches: number; opponents: Set<string> }>();
  for (const m of matches) {
    for (const [name, opponent] of [
      [m.player1, m.player2],
      [m.player2, m.player1],
    ]) {
      const key = normalizeName(name);
      if (!key) continue;
      const entry = names.get(key) ?? { spellings: new Map(), matches: 0, opponents: new Set<string>() };
      entry.spellings.set(name.trim(), (entry.spellings.get(name.trim()) ?? 0) + 1);
      entry.matches++;
      entry.opponents.add(opponent.trim());
      names.set(key, entry);
    }
  }

  const issues: (NameIssue & { candidates: (Known & { cost: number })[]; opponentIds: number[] })[] = [];
  for (const entry of names.values()) {
    const name = [...entry.spellings].sort((a, b) => b[1] - a[1])[0][0];
    if (lookup(name, known.byWord).length) continue;
    const s = stored(name);
    const surname = s.surname.trim();
    if (!surname) continue;
    const candidates = known.all
      .map((k) => {
        const initialOff = Boolean(s.initial && k.initial && s.initial !== k.initial);
        return { ...k, cost: editDistance(surname, k.surname) + (initialOff ? 1 : 0) };
      })
      .filter((k) => k.cost <= allowed(surname))
      .sort((a, b) => a.cost - b.cost)
      .slice(0, 12);
    const opponentIds = [...entry.opponents].flatMap((o) => lookup(o, known.byWord).map((k) => k.id));
    issues.push({ name, matches: entry.matches, opponents: [...entry.opponents].sort(), suggestions: [], candidates, opponentIds });
  }

  // Games each candidate played against the opponents: the strongest sign it's the right player.
  const pairs = new Map<string, { pairLo: number; pairHi: number }>();
  for (const i of issues) {
    for (const c of i.candidates) {
      for (const o of i.opponentIds) {
        if (o !== c.id) pairs.set(`${Math.min(c.id, o)}-${Math.max(c.id, o)}`, { pairLo: Math.min(c.id, o), pairHi: Math.max(c.id, o) });
      }
    }
  }
  const counts = new Map<string, number>();
  const list = [...pairs.values()];
  for (let i = 0; i < list.length; i += 300) {
    const rows = await prisma.ttEvent.groupBy({ by: ["pairLo", "pairHi"], where: { OR: list.slice(i, i + 300) }, _count: { _all: true } });
    for (const r of rows) counts.set(`${r.pairLo}-${r.pairHi}`, r._count._all);
  }

  return {
    checked: names.size,
    issues: issues
      .map(({ candidates, opponentIds, ...issue }) => {
        // Several BetsAPI players can share the short name: one suggestion each.
        const byName = new Map<string, NameSuggestion & { cost: number }>();
        for (const c of candidates) {
          const meetings = opponentIds.reduce((n, o) => n + (counts.get(`${Math.min(c.id, o)}-${Math.max(c.id, o)}`) ?? 0), 0);
          const had = byName.get(c.short);
          byName.set(c.short, { name: c.short, meetings: (had?.meetings ?? 0) + meetings, cost: Math.min(had?.cost ?? c.cost, c.cost) });
        }
        const suggestions = [...byName.values()]
          .sort((a, b) => Number(b.meetings > 0) - Number(a.meetings > 0) || a.cost - b.cost || b.meetings - a.meetings)
          .slice(0, 3)
          .map(({ name, meetings }) => ({ name, meetings }));
        return { ...issue, suggestions };
      })
      // Ones a suggestion has played the opponents first, then any suggestion, then nothing close; most used first.
      .sort((a, b) => rank(b) - rank(a) || b.matches - a.matches || a.name.localeCompare(b.name)),
  };
}

export interface NameFix {
  from: string;
  to: string;
}

/**
 * Renames a player in all your matches (either side). A match that then is the
 * same game as another one you have is combined into it (see combineMatches);
 * one that can't be is left as it was and listed with the reason.
 */
export async function applyNameFixes(
  prisma: PrismaClient,
  userId: string,
  fixes: NameFix[],
  now = new Date(),
): Promise<{ renamed: number; combined: number; skipped: { match: string; reason: string }[] }> {
  const wanted = new Map(fixes.map((f) => [normalizeName(f.from), shortPlayerName(f.to.trim())]));
  const matches = await prisma.match.findMany({ where: { userId }, select: { id: true, player1: true, player2: true }, orderBy: { startsAt: "asc" } });
  let renamed = 0;
  let combined = 0;
  const skipped: { match: string; reason: string }[] = [];
  for (const m of matches) {
    const player1 = wanted.get(normalizeName(m.player1)) ?? m.player1;
    const player2 = wanted.get(normalizeName(m.player2)) ?? m.player2;
    if (player1 === m.player1 && player2 === m.player2) continue;
    try {
      const updated = await updateMatch(prisma, userId, m.id, { player1, player2, combine: true }, now);
      if (updated.id === m.id) renamed++;
      else combined++;
    } catch (err) {
      // Combined into another one earlier in this run.
      if (err instanceof ServiceError && err.code === "not_found") continue;
      skipped.push({ match: `${m.player1} vs ${m.player2}`, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { renamed, combined, skipped };
}
