import { normalizeLeague, type Competition } from "@/lib/leagues";
import { cleanEnvValue } from "@/lib/env";

/**
 * BetsAPI (betsapi.com) for table tennis: upcoming and finished matches with
 * set scores, and bookmaker odds. The token goes in the query string
 * (`token=`), the only way BetsAPI accepts it; it's read from BETSAPI_TOKEN on
 * the server and never sent to the browser. Every response is read
 * defensively: anything unexpected is skipped, never guessed.
 */

export const TABLE_TENNIS_SPORT_ID = 92;
const HOSTS = ["https://api.b365api.com", "https://api.betsapi.com"];
/** BetsAPI returns 50 events per page and allows page 1..100. */
export const PER_PAGE = 50;
export const MAX_PAGE = 100;

export interface TtPlayerRef {
  id: number;
  name: string;
}

/** One match as stored (see TtEvent). */
export interface ParsedEvent {
  id: number;
  leagueId: number;
  league: Competition;
  time: Date;
  status: number;
  home: TtPlayerRef;
  away: TtPlayerRef;
  homeSets: number | null;
  awaySets: number | null;
  /** Points in each set, in order (empty when not known). */
  homePoints: number[];
  awayPoints: number[];
}

export interface ParsedOdds {
  homeOdds: number | null;
  awayOdds: number | null;
  totalLine: number | null;
  overOdds: number | null;
  underOdds: number | null;
}

export class BetsApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** BetsAPI's own error code, e.g. "PARAM_INVALID". */
    readonly code?: string,
  ) {
    super(message);
    this.name = "BetsApiError";
  }
}

/** BetsAPI no longer takes this event id (e.g. a match it removed): skip that match, don't fail the run. */
export function unknownEvent(err: unknown): boolean {
  return err instanceof BetsApiError && err.code === "PARAM_INVALID" && /event_id/i.test(err.message);
}

/**
 * The leagues followed, from BetsAPI's league name: "TT Cup", "TT Elite
 * Series", "Czech Liga Pro" (and their men's / women's variants). Stricter
 * than canonicalCompetition, so other "... Cup" / "Elite ..." leagues aren't
 * picked up.
 */
export function followedLeague(name: string | null | undefined): Competition | null {
  const key = normalizeLeague(name);
  if (key.startsWith("ttcup")) return "TT CUP";
  if (key.startsWith("ttelite")) return "TT ELITE";
  if (key.startsWith("czechligapro") || key.startsWith("ligapro")) return "CZECH LIGA PRO";
  return null;
}

const int = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function player(v: unknown): TtPlayerRef | null {
  const p = v as { id?: unknown; name?: unknown } | null;
  const id = int(p?.id);
  const name = str(p?.name).slice(0, 80);
  return id && name ? { id, name } : null;
}

/**
 * A match from any events endpoint, or null when it isn't a TT Cup / TT Elite
 * / Czech Liga Pro match or is missing what's needed. "ss" is the sets
 * ("3-2"); "scores" holds each set's points ({"1": {"home": "11", "away": "7"}}).
 */
export function parseEvent(raw: unknown): ParsedEvent | null {
  const e = raw as Record<string, unknown> | null;
  if (!e || typeof e !== "object") return null;
  if (e.sport_id !== undefined && String(e.sport_id) !== String(TABLE_TENNIS_SPORT_ID)) return null;
  const id = int(e.id);
  const league = e.league as { id?: unknown; name?: unknown } | undefined;
  const leagueId = int(league?.id);
  const competition = followedLeague(str(league?.name));
  const time = int(e.time);
  const home = player(e.home);
  const away = player(e.away);
  const status = num(e.time_status);
  if (!id || !leagueId || !competition || !time || !home || !away || status === null || home.id === away.id) return null;

  const sets = str(e.ss).match(/^(\d+)\s*-\s*(\d+)$/);
  const homePoints: number[] = [];
  const awayPoints: number[] = [];
  const scores = e.scores as Record<string, { home?: unknown; away?: unknown }> | null | undefined;
  if (scores && typeof scores === "object") {
    const keys = Object.keys(scores)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b));
    for (const k of keys) {
      const h = num(scores[k]?.home);
      const a = num(scores[k]?.away);
      // A set not played yet shows as empty: stop there.
      if (h === null || a === null || h < 0 || a < 0 || h > 99 || a > 99 || (h === 0 && a === 0)) break;
      homePoints.push(h);
      awayPoints.push(a);
    }
  }
  return {
    id,
    leagueId,
    league: competition,
    time: new Date(time * 1000),
    status,
    home,
    away,
    homeSets: sets ? Number(sets[1]) : null,
    awaySets: sets ? Number(sets[2]) : null,
    homePoints,
    awayPoints,
  };
}

/** A finished match whose set points are missing from the list (they're then read from /event/view). */
export function needsSetScores(e: ParsedEvent): boolean {
  return e.status === 3 && e.homeSets !== null && e.awaySets !== null && e.homePoints.length < e.homeSets + e.awaySets;
}

/** Decimal odds above 1, else null. */
const odds = (v: unknown) => {
  const n = num(v);
  return n !== null && n > 1 && n < 1000 ? n : null;
};

/**
 * Pre-match odds from /v2/event/odds: 92_1 = match winner (home_od, away_od),
 * 92_3 = total points (handicap = the line, over_od, under_od). Entries are
 * newest first; the newest one from before the start (no score yet) counts.
 */
export function parseOdds(raw: unknown): ParsedOdds {
  const markets = ((raw as { results?: { odds?: unknown } } | null)?.results?.odds ?? {}) as Record<string, unknown>;
  const pick = (key: string) => {
    const list = Array.isArray(markets[key]) ? (markets[key] as Record<string, unknown>[]) : [];
    return list.find((o) => o && !str(o.ss)) ?? list[0] ?? null;
  };
  const ml = pick(`${TABLE_TENNIS_SPORT_ID}_1`);
  const total = pick(`${TABLE_TENNIS_SPORT_ID}_3`);
  const line = num(total?.handicap);
  return {
    homeOdds: odds(ml?.home_od),
    awayOdds: odds(ml?.away_od),
    totalLine: line !== null && line > 10 && line < 200 ? line : null,
    overOdds: odds(total?.over_od),
    underOdds: odds(total?.under_od),
  };
}

export interface BetsApi {
  /** Upcoming (or ended) matches: one page, with the total number of results. */
  events(kind: "upcoming" | "ended", params: { leagueId?: number; day?: string; page?: number }): Promise<{ results: unknown[]; total: number }>;
  /** Up to 10 matches by id (with set scores). */
  view(ids: number[]): Promise<unknown[]>;
  odds(eventId: number): Promise<ParsedOdds>;
  /** Requests left this hour, from the last response (null until known). */
  remaining(): number | null;
  /** Requests made by this client. */
  used(): number;
}

/** A client for the token, or null when BETSAPI_TOKEN isn't set. */
export function createBetsApi(opts: { token?: string; fetchImpl?: typeof fetch; hosts?: string[]; timeoutMs?: number } = {}): BetsApi | null {
  // Pasted into a hosting dashboard: quotes, spaces or "BETSAPI_TOKEN=" are tidied away.
  const token = cleanEnvValue(opts.token ?? process.env.BETSAPI_TOKEN ?? "", "BETSAPI_TOKEN");
  if (!token) return null;
  const hosts = opts.hosts ?? (process.env.BETSAPI_BASE_URL ? [process.env.BETSAPI_BASE_URL.replace(/\/$/, "")] : HOSTS);
  const doFetch = opts.fetchImpl ?? fetch;
  // Busy pages can be slow; the sync stops starting new requests after its 20 s budget anyway.
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let remaining: number | null = null;
  let used = 0;

  const get = async (path: string, params: Record<string, string | number | undefined>): Promise<Record<string, unknown>> => {
    const query = new URLSearchParams({ token });
    for (const [k, v] of Object.entries(params)) if (v !== undefined) query.set(k, String(v));
    let last: unknown;
    for (const host of hosts) {
      try {
        used++;
        const res = await doFetch(`${host}${path}?${query}`, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
        const left = Number(res.headers.get("x-ratelimit-remaining"));
        if (res.headers.has("x-ratelimit-remaining") && Number.isFinite(left)) remaining = left;
        if (res.status === 401 || res.status === 403) throw new BetsApiError("BetsAPI refused the token - check BETSAPI_TOKEN and that your package covers table tennis.", res.status);
        if (res.status === 429) throw new BetsApiError("BetsAPI's hourly request limit is used up.", 429);
        if (!res.ok) throw new BetsApiError(`BetsAPI returned ${res.status}`, res.status);
        const body = (await res.json()) as Record<string, unknown>;
        if (Number(body.success) !== 1) {
          throw new BetsApiError(`BetsAPI error: ${str(body.error) || "unknown"}${body.error_detail ? ` (${str(body.error_detail)})` : ""}`, undefined, str(body.error) || undefined);
        }
        return body;
      } catch (err) {
        // A refused token or a used-up limit is the same on every host.
        if (err instanceof BetsApiError && (err.status === 401 || err.status === 403 || err.status === 429)) throw err;
        // So is an answer with BetsAPI's own error (e.g. PARAM_INVALID).
        if (err instanceof BetsApiError && err.code) throw err;
        // No answer in time: waiting on the other host too would use up the run, so it's tried again next minute.
        if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
          throw new BetsApiError(`BetsAPI didn't answer within ${Math.round(timeoutMs / 1000)} seconds - it's tried again next minute.`);
        }
        last = err;
      }
    }
    throw last instanceof Error ? last : new BetsApiError("BetsAPI couldn't be reached.");
  };

  return {
    async events(kind, params) {
      const body = await get(`/v3/events/${kind}`, { sport_id: TABLE_TENNIS_SPORT_ID, league_id: params.leagueId, day: params.day, page: params.page ?? 1 });
      const pager = body.pager as { total?: unknown } | undefined;
      const results = Array.isArray(body.results) ? body.results : [];
      return { results, total: num(pager?.total) ?? results.length };
    },
    async view(ids) {
      if (!ids.length) return [];
      const body = await get("/v1/event/view", { event_id: ids.slice(0, 10).join(",") });
      return Array.isArray(body.results) ? body.results : [];
    },
    async odds(eventId) {
      return parseOdds(await get("/v2/event/odds", { event_id: eventId, odds_market: "1,3" }));
    },
    remaining: () => remaining,
    used: () => used,
  };
}
