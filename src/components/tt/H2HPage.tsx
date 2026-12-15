"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { DateTime } from "luxon";
import { edgeTone } from "@/lib/tt/h2h";
import { TONE_CLASS, firstSetTone, fiveSetTone, h2hTone, ouTone, overtimeTone, splitTone, sweepTone, type Tone } from "@/lib/tt/stat-tones";
import { BellPlus, Check, LayoutGrid, Loader2, Rows3, Search, Swords, TriangleAlert } from "lucide-react";
import type { TtMatch, TtMatchDetail } from "@/lib/tt/queries";
import type { SyncStatus } from "@/lib/tt/sync";
import { UPCOMING_HOURS, UPCOMING_LIMIT, americanOdds, type Rate } from "@/lib/tt/h2h";
import { botLabel, limitText, type PlayerForm } from "@/lib/tt/bot";
import { COMPETITIONS } from "@/lib/leagues";
import { api } from "@/lib/client-api";
import { formatDayLabel, formatTime } from "@/lib/format";
import { useSettings } from "../SettingsProvider";
import { useNotifications } from "../NotificationProvider";
import { Segmented } from "../Segmented";
import { useNow } from "../useNow";
import { MatchSheet } from "./MatchSheet";
import { LookupGame } from "./LookupGame";
import { allBotPlayAlarms } from "@/lib/tt/bot-alarm";

/**
 * H2H: today's TT Cup / TT Elite / Czech Liga Pro matches from BetsAPI, each
 * with its head-to-head numbers. Click one for the full sheet.
 */
export function H2HPage({ initial, initialStatus }: { initial: TtMatch[]; initialStatus: SyncStatus | null }) {
  const { settings } = useSettings();
  const { poll } = useNotifications();
  const [matches, setMatches] = useState(initial);
  const [status, setStatus] = useState(initialStatus);
  const [league, setLeague] = useState<string>("ALL");
  const [open, setOpen] = useState<number | null>(null);
  // A game BetsAPI doesn't list, looked up by hand.
  const [lookingUp, setLookingUp] = useState(false);
  const [lookup, setLookup] = useState<TtMatchDetail | null>(null);
  // Table (the default) or compact cards; remembered on this device.
  const view = useSyncExternalStore(viewStore.subscribe, viewStore.read, () => viewStore.fallback);
  // Minimum meetings; remembered on this device.
  const min = useSyncExternalStore(minStore.subscribe, minStore.read, () => minStore.fallback);
  // Every game, or only the bot plays; remembered on this device.
  const games = useSyncExternalStore(gamesStore.subscribe, gamesStore.read, () => gamesStore.fallback);

  const reload = useCallback(async () => {
    try {
      const res = await api<{ matches: TtMatch[]; status: SyncStatus }>("/api/tt/matches");
      setMatches(res.matches);
      setStatus(res.status);
    } catch {
      /* keep what's shown */
    }
  }, []);

  // As often as the server refreshes the list (every 5 minutes online, every minute on your own computer), while on screen.
  const reloadSeconds = status?.reloadSeconds ?? 300;
  useEffect(() => {
    const every = Math.max(reloadSeconds, poll.dashboard) * 1000;
    const timer = setInterval(() => document.visibilityState === "visible" && void reload(), every);
    const onVisible = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload, poll.dashboard, reloadSeconds]);

  const inLeague = useMemo(() => (league === "ALL" ? matches : matches.filter((m) => m.league === league)), [matches, league]);
  const shown = useMemo(() => inLeague.filter((m) => m.summary.matches >= Number(min) && (games === "all" || m.bot || m.sweep)), [inLeague, min, games]);
  const botCount = useMemo(() => inLeague.filter((m) => m.bot || m.sweep).length, [inLeague]);
  const index = open === null ? -1 : shown.findIndex((m) => m.id === open);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Swords className="h-5 w-5 text-accent" /> Matchups
          </h1>
          <p className="text-sm text-muted">
            Upcoming TT Cup, TT Elite and Czech Liga Pro matches with the players&apos; head-to-head · times in {settings.timezone} · click a match for the full stats
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="League"
            value={league}
            options={[{ id: "ALL", label: "All" }, ...COMPETITIONS.map((c) => ({ id: c, label: c }))]}
            onChange={setLeague}
          />
          <Segmented
            label="Minimum meetings"
            value={min}
            options={[
              { id: "0", label: "Any H2H" },
              { id: "10", label: "10+ games" },
              { id: "20", label: "20+ games" },
            ]}
            onChange={(v) => minStore.set(v as typeof min)}
          />
          <Segmented
            label="Games"
            value={games}
            options={[
              { id: "all", label: "All games" },
              { id: "bot", label: `Bot plays (${botCount})` },
            ]}
            onChange={(v) => gamesStore.set(v as typeof games)}
          />
          <div className="flex rounded-lg border border-line bg-panel p-0.5 text-xs" role="radiogroup" aria-label="Show as">
            {(
              [
                ["table", "Table", Rows3],
                ["cards", "Cards", LayoutGrid],
              ] as const
            ).map(([v, label, Icon]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={view === v}
                onClick={() => viewStore.set(v)}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 ${view === v ? "bg-panel-2 font-semibold text-text" : "text-muted hover:text-text"}`}
              >
                <Icon className="h-3.5 w-3.5" /> {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <SyncNote status={status} />

      <AddAllBotPlays matches={inLeague} league={league} />

      {lookingUp ? (
        <LookupGame onFound={setLookup} onClose={() => setLookingUp(false)} />
      ) : (
        <button type="button" className="flex w-fit items-center gap-1.5 text-xs text-accent hover:underline" onClick={() => setLookingUp(true)}>
          <Search className="h-3.5 w-3.5" /> A game missing? Look it up
        </button>
      )}
      {matches.length >= UPCOMING_LIMIT && (
        <p className="text-xs text-warn">Showing the first {UPCOMING_LIMIT} matches of the next {UPCOMING_HOURS} hours; later ones appear as these start.</p>
      )}

      {shown.length === 0 ? (
        <p className="card px-4 py-12 text-center text-sm text-muted">
          {inLeague.length > 0 ? (
            <>
              {games === "bot" ? `No bot plays in the next ${UPCOMING_HOURS} hours yet.` : `None of the ${inLeague.length} upcoming matches have ${min}+ meetings yet.`}{" "}
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => {
                  minStore.set("0");
                  gamesStore.set("all");
                }}
              >
                Show all
              </button>
            </>
          ) : status?.configured ? (
            `No upcoming matches in the next ${UPCOMING_HOURS} hours yet - they appear as BetsAPI lists them.`
          ) : (
            "No matches yet."
          )}
        </p>
      ) : view === "cards" ? (
        <ul className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((m) => (
            <MatchCard key={m.id} match={m} timezone={settings.timezone} active={m.id === open} onOpen={() => setOpen(m.id)} />
          ))}
        </ul>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {shown.map((m) => (
            <MatchRow key={m.id} match={m} timezone={settings.timezone} active={m.id === open} onOpen={() => setOpen(m.id)} />
          ))}
        </ul>
      )}

      {index >= 0 && (
        <MatchSheet
          match={shown[index]}
          onClose={() => setOpen(null)}
          onPrev={index > 0 ? () => setOpen(shown[index - 1].id) : null}
          onNext={index < shown.length - 1 ? () => setOpen(shown[index + 1].id) : null}
        />
      )}
      {lookup && <MatchSheet match={lookup.match} preset={lookup} onClose={() => setLookup(null)} onPrev={null} onNext={null} />}
    </div>
  );
}

function SyncNote({ status }: { status: SyncStatus | null }) {
  // "2 minutes ago" only in the browser (the server's clock would give a different text, a hydration error).
  const now = useNow();
  if (!status) return null;
  if (!status.configured) {
    return (
      <p className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          BetsAPI isn&apos;t connected yet. Add your BetsAPI token as <span className="font-mono">BETSAPI_TOKEN</span>: in the <span className="font-mono">.env</span> file
          and restart the app when you run it yourself, or in Vercel → Settings → Environment Variables and redeploy. Matches start appearing within a few
          minutes.
        </span>
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      {!status.historyDone && (
        <span className="flex items-center gap-2">
          Loading match history: {Math.round(status.historyProgress * 100)}% of 2 years
          <span className="h-1.5 w-28 overflow-hidden rounded-full bg-line">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(2, status.historyProgress * 100)}%` }} />
          </span>
          <span>(H2H numbers grow as it fills in)</span>
        </span>
      )}
      {status.catchUpDays > 0 && (
        <span className="text-warn">
          Catching up on results missed while the app was off: {status.catchUpDays} day{status.catchUpDays === 1 ? "" : "s"} left (H2H may be missing them until then)
        </span>
      )}
      <span>{status.matches.toLocaleString()} matches stored</span>
      {status.lastRunAt && now > 0 && <span>updated {DateTime.fromISO(status.lastRunAt).toRelative({ base: DateTime.fromMillis(now) })}</span>}
      {status.requestsLeft !== null && (
        <span className={status.pace === "saving" ? "text-warn" : undefined}>
          BetsAPI: {status.requestsLeft.toLocaleString()} requests left this hour
          {status.pace === "saving" ? " (few left: checking every 5 minutes, results every 30)" : ""}
        </span>
      )}
      {status.error && <span className="text-warn">{status.error}</span>}
      <details className="w-full">
        <summary className="cursor-pointer select-none hover:text-text">
          Leagues: {status.leagues.length ? status.leagues.map((l) => `${l.league} (${l.id})`).join(" · ") : "none found yet"}
        </summary>
        <div className="mt-1 rounded-lg border border-line bg-panel px-3 py-2">
          <p>Followed: every BetsAPI league named TT Elite…, TT Cup… or Czech Liga Pro…, looked up every hour.</p>
          {status.leaguesSeen.length > 0 && (
            <>
              <p className="mt-1">Table tennis leagues BetsAPI listed at the last check (upcoming matches):</p>
              <ul className="mt-0.5 columns-1 gap-4 sm:columns-2">
                {status.leaguesSeen.map((l) => (
                  <li key={l.id} className={l.follows ? "font-semibold text-text" : ""}>
                    {l.name} <span className="tabular">({l.id})</span> · {l.upcoming}
                    {l.follows ? ` · followed as ${l.follows}` : ""}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </details>
    </div>
  );
}

/**
 * A choice remembered on this device (localStorage, else memory when storage
 * is blocked), read with useSyncExternalStore so the server render and the
 * first client render agree.
 */
function stored<T extends string>(key: string, allowed: readonly T[], fallback: T) {
  const listeners = new Set<() => void>();
  let memory = fallback;
  return {
    read(): T {
      try {
        const v = window.localStorage.getItem(key);
        return (allowed as readonly string[]).includes(v ?? "") ? (v as T) : fallback;
      } catch {
        return memory;
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      const onStorage = (e: StorageEvent) => e.key === key && listener();
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
      };
    },
    set(v: T) {
      memory = v;
      try {
        window.localStorage.setItem(key, v);
      } catch {
        /* kept in memory instead */
      }
      listeners.forEach((l) => l());
    },
    fallback,
  };
}

const viewStore = stored("tt-h2h-view", ["table", "cards"] as const, "table");
/** Only matches whose players have met at least this often ("0" = any). */
const minStore = stored("tt-h2h-min", ["0", "10", "20"] as const, "0");
const gamesStore = stored("tt-h2h-games", ["all", "bot"] as const, "all");

/** "Tomorrow" under the time, for matches not today. */
function DayTag({ time, timezone }: { time: string; timezone: string }) {
  const now = useNow();
  if (!now) return null;
  const day = formatDayLabel(time, timezone, new Date(now));
  return day === "Today" ? null : <span className="block text-[10px] font-normal text-amber-200/80">{day}</span>;
}

/** Started (in play, or past its start time): a red LIVE tag. Starting within the hour: "in 12m". */
function useStarted(m: TtMatch): { started: boolean; minutes: number | null } {
  const now = useNow();
  if (m.status === 1) return { started: true, minutes: null };
  if (!now) return { started: false, minutes: null };
  const ms = Date.parse(m.time) - now;
  return ms <= 0 ? { started: true, minutes: null } : { started: false, minutes: Math.ceil(ms / 60_000) };
}

function StartTag({ match: m }: { match: TtMatch }) {
  const { started, minutes } = useStarted(m);
  if (started)
    return (
      <span className="mt-0.5 flex w-fit items-center gap-1 rounded bg-under/20 px-1.5 py-px text-[10px] font-bold tracking-wide text-under" title="This game has started">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-under motion-reduce:animate-none" /> LIVE
      </span>
    );
  if (minutes !== null && minutes <= 60) return <span className="block text-[10px] font-normal text-muted">in {minutes}m</span>;
  return null;
}

/** A player's record today ("2-1 today"); nothing before his first game. */
function FormTag({ form }: { form: PlayerForm }) {
  if (!form.played) return null;
  return (
    <span className="shrink-0 text-[10px] font-normal tabular text-muted" title="Won-lost (any opponent) in the hours before this match">
      {form.won}-{form.lost} today
    </span>
  );
}

/** The sweep bot play pill: "BOT 0.5U SWEEP · Lubas". */
function SweepPill({ match: m, className = "" }: { match: TtMatch; className?: string }) {
  if (!m.sweep) return null;
  const name = m.sweep.player === "home" ? m.home.name : m.away.name;
  return (
    <span
      className={`inline-flex w-fit items-center gap-1.5 rounded-full border border-violet-400/50 bg-violet-500/15 px-2 py-0.5 text-[11px] font-semibold text-violet-200 ${className}`}
      title={`Sweep bot play: ${name} won 3-0 in ${m.sweep.rate}% of ${m.sweep.meetings} meetings and ${m.sweep.recentRate}% of the last 10`}
    >
      <span className="rounded-full bg-violet-400 px-1.5 text-[9px] font-bold text-slate-950">BOT</span>
      {m.sweep.units}U SWEEP <span className="font-normal text-violet-200/80">· {name}</span>
    </span>
  );
}

/** The bot play pill: "BOT 1.5U O74.5 · up to 77.5" (past that line it's no longer a bot play). */
function BotPill({ match: m, className = "" }: { match: TtMatch; className?: string }) {
  if (!m.bot) return null;
  return (
    <span
      className={`inline-flex w-fit items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200 ${className}`}
      title={`Bot play: score ${m.bot.score}. Bet only while the line is ${m.bot.limit} or ${m.bot.pick === "OVER" ? "lower" : "higher"}.${m.bot.formCut ? ` Half stake: the underdog has beaten the favourite ${m.bot.underdogWins}× today.` : ""}`}
    >
      <span className="rounded-full bg-amber-400 px-1.5 text-[9px] font-bold text-slate-950">BOT</span>
      {botLabel(m.bot)} <span className="font-normal text-amber-200/80">· {limitText(m.bot.pick, m.bot.limit)}</span>
      {m.bot.formCut && <span className="font-normal text-warn">· form ↓</span>}
    </span>
  );
}

/** "51%" in its colour (see lib/tt/stat-tones). */
function Pct({ r, strong = false, tone = "plain" }: { r: Rate; strong?: boolean; tone?: Tone }) {
  if (r.pct === null) return <span className="text-muted">–</span>;
  return <span className={`tabular ${strong ? "font-semibold" : ""} ${TONE_CLASS[tone]}`}>{r.pct}%</span>;
}

/** The EDGE bar and its value, the one other coloured number. */
function EdgeBar({ match: m }: { match: TtMatch }) {
  return (
    <>
      <span className="h-1.5 w-full overflow-hidden rounded-full bg-line">
        {m.edge && <span className={`block h-full rounded-full ${EDGE_BAR[edgeTone(m.edge.edge)]}`} style={{ width: `${Math.max(2, m.edge.edge)}%` }} />}
      </span>
      <span className="shrink-0 text-center text-xs tabular text-muted">{m.edge ? `${m.edge.edge}% ${m.edge.side === "OVER" ? "O" : "U"}` : "—"}</span>
    </>
  );
}

/** Green at 70+, gold at 50-69, grey below. */
const EDGE_BAR = { strong: "bg-over", fair: "bg-amber-400", weak: "bg-slate-500" } as const;

const edgeTitle = (m: TtMatch) =>
  m.edge
    ? `EDGE ${m.edge.edge}% ${m.edge.side} at ${m.line} (${m.edge.meetings} meetings):\n${m.edge.signals.map((x) => `${x.label}: ${x.pct}% → ${Math.round(x.score * 100)} (×${x.weight})`).join("\n")}`
    : "EDGE needs 5+ meetings with scores";

/** The compact card view: players, odds and start on top, then the numbers that matter most. */
function MatchCard({ match: m, timezone, active, onOpen }: { match: TtMatch; timezone: string; active: boolean; onOpen: () => void }) {
  const s = m.summary;
  const { started } = useStarted(m);
  const pill = (label: string, value: React.ReactNode) => (
    <span className="inline-flex items-baseline gap-1.5 rounded-md bg-panel-2 px-2 py-1 text-xs">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</span>
      <span className="font-semibold tabular text-text">{value}</span>
    </span>
  );
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={`card flex h-full w-full flex-col gap-2.5 p-3 text-left transition-[transform,border-color] duration-150 hover:border-muted/40 active:scale-[.985] motion-reduce:transition-none ${active ? "border-amber-400/70" : m.bot || m.sweep ? "border-amber-400/35 bg-amber-400/[.04]" : ""} ${started && !active ? "opacity-55 hover:opacity-100" : ""}`}
      >
        <span className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-2">
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 truncate text-sm font-semibold">
              {m.home.name} <OddsChip odds={m.odds.homeOdds} /> <FormTag form={m.form.home} />
            </span>
            <span className="flex items-center gap-1.5 truncate text-sm font-semibold">
              {m.away.name} <OddsChip odds={m.odds.awayOdds} /> <FormTag form={m.form.away} />
            </span>
          </span>
          <span className="flex flex-col items-end gap-1 text-xs text-muted">
            <span className="text-sm font-semibold tabular text-text">
              {formatTime(m.time, timezone)}
          <DayTag time={m.time} timezone={timezone} />
              <StartTag match={m} />
            </span>
            <span className="chip bg-panel-2 text-[10px]">{m.league}</span>
          </span>
        </span>
        <BotPill match={m} />
        <SweepPill match={m} />
        {s.matches === 0 ? (
          <span className="text-xs italic text-muted">No H2H found yet</span>
        ) : (
          <>
            <span className="flex flex-wrap gap-1.5">
              {pill("H2H", <span className={TONE_CLASS[h2hTone(s.matches)]}>{s.matches}</span>)}
              {pill(`O/U ${m.line}`, <Pct r={s.over} tone={ouTone(s.over.pct)} />)}
              {pill("Sweep", <Pct r={s.sweep} tone={sweepTone(s.sweep.pct)} />)}
              {s.lastPoints !== null && pill("Last", `${s.lastPoints} pts`)}
            </span>
            <span className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 text-xs text-muted" title={edgeTitle(m)}>
              EDGE <EdgeBar match={m} />
            </span>
          </>
        )}
      </button>
    </li>
  );
}

function OddsChip({ odds }: { odds: number | null }) {
  const text = americanOdds(odds);
  if (!text) return null;
  return <span className={`chip tabular ${text.startsWith("+") ? "bg-over/10 text-over" : "bg-line text-muted"}`}>{text}</span>;
}

function MatchRow({ match: m, timezone, active, onOpen }: { match: TtMatch; timezone: string; active: boolean; onOpen: () => void }) {
  const s = m.summary;
  const { started } = useStarted(m);
  const label = (t: string) => <span className="w-14 shrink-0 text-[10px] font-semibold uppercase tracking-wide text-muted">{t}</span>;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={`grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-3 py-2.5 text-left transition-colors hover:bg-panel-2/60 md:grid-cols-[minmax(0,14rem)_5rem_6rem_minmax(0,1fr)_minmax(0,1fr)_6rem] ${active ? "bg-panel-2/80" : ""} ${m.bot || m.sweep ? "border-l-2 border-amber-400 bg-amber-400/[.04]" : "border-l-2 border-transparent"} ${started && !active ? "opacity-55 hover:opacity-100" : ""}`}
      >
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 truncate text-sm font-semibold">
            {m.home.name} <OddsChip odds={m.odds.homeOdds} /> <FormTag form={m.form.home} />
          </span>
          <span className="flex items-center gap-1.5 truncate text-sm font-semibold">
            {m.away.name} <OddsChip odds={m.odds.awayOdds} /> <FormTag form={m.form.away} />
          </span>
          <span className="chip mt-1 bg-panel-2 text-[10px] text-muted">{m.league}</span>
          <BotPill match={m} className="mt-1 flex" />
          <SweepPill match={m} className="mt-1 flex" />
        </span>
        <span className="text-right text-sm font-semibold tabular md:text-left">
          {formatTime(m.time, timezone)}
          <DayTag time={m.time} timezone={timezone} />
          <StartTag match={m} />
        </span>
        <span className="hidden text-xs md:block">
          {s.lastPoints !== null ? (
            <>
              <span className="text-base font-semibold tabular text-text">{s.lastPoints}</span> <span className="text-muted">pts</span>
              <span className="block text-[11px] text-muted">{s.lastTime ? DateTime.fromISO(s.lastTime).setZone(timezone).toFormat("dd.MM.yyyy") : ""}</span>
            </>
          ) : (
            <span className="text-under">—</span>
          )}
        </span>
        {s.matches === 0 ? (
          <span className="col-span-2 text-xs italic text-under md:col-span-2">No H2H found</span>
        ) : (
          <>
            <span className="col-span-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs md:col-span-1 md:grid-cols-1">
              <span className="flex items-center">
                {label("H2H")}
                <span className={`font-semibold tabular ${TONE_CLASS[h2hTone(s.matches)]}`}>{s.matches}</span>
              </span>
              <span className="flex items-center">
                {label("Sweep")}
                <Pct r={s.sweep} tone={sweepTone(s.sweep.pct)} />
              </span>
              <span className="flex items-center">
                {label("O18.5")}
                <Pct r={s.firstSetOver} tone={firstSetTone(s.firstSetOver.pct)} />
              </span>
              <span className="flex items-center">
                {label("OT")}
                <span className={`tabular ${TONE_CLASS[overtimeTone(s.overtimeSets.pct)]}`}>
                  {s.overtimePerMatch ?? "–"} · {s.overtimeSets.pct ?? "–"}%
                </span>
              </span>
            </span>
            <span className="col-span-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs md:col-span-1 md:grid-cols-1">
              <span className="flex items-center">
                {label(`O/U ${m.line}`)}
                <span className={`tabular ${TONE_CLASS[ouTone(s.over.pct)]}`}>
                  {s.over.n}/{s.over.of - s.over.n} · <Pct r={s.over} tone={ouTone(s.over.pct)} strong />
                </span>
              </span>
              <span className="flex items-center" title="Average total points of their meetings">
                {label("Avg")}
                <span className="tabular text-text">{s.avgPoints ?? "–"}</span>
              </span>
              <span className="flex items-center">
                {label("Split")}
                <Pct r={s.split} tone={splitTone(s.split.pct)} />
              </span>
              <span className="flex items-center">
                {label("5-set")}
                <Pct r={s.fiveSets} tone={fiveSetTone(s.fiveSets.pct)} />
              </span>
            </span>
          </>
        )}
        <span className="col-span-2 flex items-center gap-2 md:col-span-1 md:flex-col md:items-stretch md:gap-1" title={edgeTitle(m)}>
          <EdgeBar match={m} />
        </span>
      </button>
    </li>
  );
}

/**
 * Adds every upcoming bot play shown (in the league chosen) to your alarms in one go, each the way the
 * sheet's Add alarm saves it. Games already on your dashboard are skipped.
 */
function AddAllBotPlays({ matches, league }: { matches: TtMatch[]; league: string }) {
  const { settings } = useSettings();
  const { notify } = useNotifications();
  const minute = Math.floor(useNow() / 60_000);
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  const plays = useMemo(() => allBotPlayAlarms(matches, settings, new Date(minute * 60_000)), [matches, settings, minute]);
  if (!plays.length && !state.done) return null;

  const add = async () => {
    const lines = plays.map((p) => `${formatTime(p.match.time, settings.timezone)}  ${p.match.home.name} vs ${p.match.away.name} · ${p.label}`);
    const sweeps = plays.filter((p) => p.payload.selection === "SWEEP").length;
    const what = `${plays.length} bot play${plays.length === 1 ? "" : "s"}${sweeps ? ` (${plays.length - sweeps} over/under, ${sweeps} sweep${sweeps === 1 ? "" : "s"})` : ""}`;
    const shown = lines.slice(0, 20).join("\n") + (lines.length > 20 ? `\n…and ${lines.length - 20} more` : "");
    if (!window.confirm(`Add ${what} to your alarms, each with your ${settings.defaultReminderMinutes}-minute reminder?\n\n${shown}\n\nGames already on your dashboard are skipped.`)) return;
    setState({ busy: true });
    let created = 0;
    let already = 0;
    const failed: string[] = [];
    try {
      for (let i = 0; i < plays.length; i += 50) {
        const chunk = plays.slice(i, i + 50);
        const res = await api<{ results: { status: string; message?: string }[] }>("/api/matches", { method: "POST", json: { matches: chunk.map((p) => p.payload) } });
        res.results.forEach((r, j) => {
          if (r.status === "created") created++;
          else if (r.status === "duplicate" || r.status === "similar") already++;
          else failed.push(`${chunk[j].match.home.name} vs ${chunk[j].match.away.name}: ${r.message ?? r.status}`);
        });
      }
      const done = [`${created} added`, already ? `${already} already on your dashboard` : null, failed.length ? `${failed.length} not added` : null].filter(Boolean).join(" · ");
      setState({ busy: false, done, error: failed.length ? failed.join("\n") : undefined });
      notify("Bot plays added", done);
    } catch (err) {
      setState({ busy: false, error: `${err instanceof Error ? err.message : String(err)}${created ? ` (${created} were added before it stopped; run it again for the rest)` : ""}` });
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="btn bg-over px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-over/85 disabled:opacity-60"
        disabled={state.busy || !plays.length}
        onClick={() => void add()}
      >
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BellPlus className="h-3.5 w-3.5" />}
        Add all bot plays to alarms ({plays.length}{league === "ALL" ? "" : ` in ${league}`})
      </button>
      {state.done && (
        <span className="flex items-center gap-1 text-xs text-over">
          <Check className="h-3.5 w-3.5" /> {state.done}
        </span>
      )}
      {state.error && <p className="w-full whitespace-pre-line text-[11px] text-under">{state.error}</p>}
    </div>
  );
}
