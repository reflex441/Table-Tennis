import type { PrismaClient } from "@/generated/prisma/client";
import { newPairHistory, type PairHistory } from "./pair-history";
import { listUpcoming, type TtMatch } from "./queries";
import { basePace, syncStatus, type SyncStatus } from "./sync";

/**
 * The Matchups list (upcoming matches with two years of H2H each) is the
 * app's most expensive request in server CPU, and its data only changes
 * when the BetsAPI sync stores new matches. So it's worked out at most once
 * per pace.listMs (5 minutes online, 1 on your own computer) per server and shared by every
 * account (it's the same for everyone). Calls that arrive while it's being
 * worked out wait for that one; a failure isn't kept. The players' meetings
 * stay in memory between those, so each time only what changed is read from
 * the database (see pair-history.ts: the full read used up Supabase's egress).
 */
export const UPCOMING_CACHE_MS = 5 * 60_000;

export interface UpcomingList {
  matches: TtMatch[];
  status: SyncStatus;
}

interface Entry<T> {
  at: number;
  value: Promise<T>;
}

export interface Slot<T> {
  entry?: Entry<T>;
}

const g = globalThis as unknown as { __ttUpcomingCache?: Slot<UpcomingList>; __ttPairHistory?: PairHistory };

/** `load` once per `ttlMs`; exported for tests. */
export function cached<T>(slot: Slot<T>, load: () => Promise<T>, now = Date.now(), ttlMs = UPCOMING_CACHE_MS): Promise<T> {
  const hit = slot.entry;
  if (hit && now - hit.at < ttlMs) return hit.value;
  const value = load();
  const entry = { at: now, value };
  slot.entry = entry;
  value.catch(() => {
    if (slot.entry === entry) slot.entry = undefined;
  });
  return value;
}

/** Games that started more than this long ago are left out, as listUpcoming does. */
const STARTED_SHOWN_MS = 10 * 60_000;

export async function cachedUpcoming(prisma: PrismaClient, now = Date.now()): Promise<UpcomingList> {
  const list = await cached(
    (g.__ttUpcomingCache ??= {}),
    async () => {
      const [matches, status] = await Promise.all([listUpcoming(prisma, new Date(now), undefined, (g.__ttPairHistory ??= newPairHistory())), syncStatus(prisma, new Date(now))]);
      return { matches, status };
    },
    now,
    basePace().listMs,
  );
  // The list can be up to 5 minutes old: drop the games that have started since then (cheap).
  return { ...list, matches: list.matches.filter((m) => Date.parse(m.time) >= now - STARTED_SHOWN_MS) };
}
