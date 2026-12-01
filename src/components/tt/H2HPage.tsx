"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DateTime } from "luxon";
import { Swords, TriangleAlert } from "lucide-react";
import type { TtMatch } from "@/lib/tt/queries";
import type { SyncStatus } from "@/lib/tt/sync";
import { americanOdds, type Rate } from "@/lib/tt/h2h";
import { COMPETITIONS } from "@/lib/leagues";
import { api } from "@/lib/client-api";
import { formatTime } from "@/lib/format";
import { useSettings } from "../SettingsProvider";
import { useNotifications } from "../NotificationProvider";
import { Segmented } from "../Segmented";
import { useNow } from "../useNow";
import { MatchSheet } from "./MatchSheet";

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

  const reload = useCallback(async () => {
    try {
      const res = await api<{ matches: TtMatch[]; status: SyncStatus }>("/api/tt/matches");
      setMatches(res.matches);
      setStatus(res.status);
    } catch {
      /* keep what's shown */
    }
  }, []);

  // New matches and odds arrive every few minutes: reload while the page is on screen.
  useEffect(() => {
    const every = Math.max(60, poll.dashboard || 180) * 1000;
    const timer = setInterval(() => document.visibilityState === "visible" && void reload(), every);
    const onVisible = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload, poll.dashboard]);

  const shown = useMemo(() => (league === "ALL" ? matches : matches.filter((m) => m.league === league)), [matches, league]);
  const index = open === null ? -1 : shown.findIndex((m) => m.id === open);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Swords className="h-5 w-5 text-accent" /> H2H
          </h1>
          <p className="text-sm text-muted">
            Upcoming TT Cup, TT Elite and Czech Liga Pro matches with the players&apos; head-to-head · times in {settings.timezone} · click a match for the full stats
          </p>
        </div>
        <Segmented
          label="League"
          value={league}
          options={[{ id: "ALL", label: "All" }, ...COMPETITIONS.map((c) => ({ id: c, label: c }))]}
          onChange={setLeague}
        />
      </div>

      <SyncNote status={status} />

      {shown.length === 0 ? (
        <p className="card px-4 py-12 text-center text-sm text-muted">
          {status?.configured ? "No upcoming matches in the next 12 hours yet - they appear as BetsAPI lists them." : "No matches yet."}
        </p>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {shown.map((m) => (
            <MatchRow key={m.id} match={m} timezone={settings.timezone} onOpen={() => setOpen(m.id)} />
          ))}
        </ul>
      )}

      {index >= 0 && (
        <MatchSheet
          key={shown[index].id}
          match={shown[index]}
          onClose={() => setOpen(null)}
          onPrev={index > 0 ? () => setOpen(shown[index - 1].id) : null}
          onNext={index < shown.length - 1 ? () => setOpen(shown[index + 1].id) : null}
        />
      )}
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
          BetsAPI isn&apos;t connected yet. Add your BetsAPI token as <span className="font-mono">BETSAPI_TOKEN</span> in Vercel → Settings → Environment
          Variables and redeploy; matches start appearing within a few minutes.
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
      <span>{status.matches.toLocaleString()} matches stored</span>
      {status.lastRunAt && now > 0 && <span>updated {DateTime.fromISO(status.lastRunAt).toRelative({ base: DateTime.fromMillis(now) })}</span>}
      {status.error && <span className="text-warn">{status.error}</span>}
    </div>
  );
}

/** "51%" coloured for over/under-type stats: green at 55%+, red at 45% or less; `neutral` for sweep / 5-set. */
function Pct({ r, strong = false, neutral = false }: { r: Rate; strong?: boolean; neutral?: boolean }) {
  if (r.pct === null) return <span className="text-muted">–</span>;
  const tone = neutral ? "text-text" : r.pct >= 55 ? "text-over" : r.pct <= 45 ? "text-under" : "text-warn";
  return <span className={`tabular ${strong ? "font-semibold" : ""} ${tone}`}>{r.pct}%</span>;
}

function OddsChip({ odds }: { odds: number | null }) {
  const text = americanOdds(odds);
  if (!text) return null;
  return <span className={`chip tabular ${text.startsWith("+") ? "bg-over/10 text-over" : "bg-line text-muted"}`}>{text}</span>;
}

function MatchRow({ match: m, timezone, onOpen }: { match: TtMatch; timezone: string; onOpen: () => void }) {
  const s = m.summary;
  const label = (t: string) => <span className="w-14 shrink-0 text-[10px] font-semibold uppercase tracking-wide text-muted">{t}</span>;
  return (
    <li>
      <button type="button" onClick={onOpen} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-3 py-2.5 text-left hover:bg-panel-2/60 md:grid-cols-[minmax(0,14rem)_5rem_6rem_minmax(0,1fr)_minmax(0,1fr)_6rem]">
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 truncate text-sm font-semibold">
            {m.home.name} <OddsChip odds={m.odds.homeOdds} />
          </span>
          <span className="flex items-center gap-1.5 truncate text-sm font-semibold">
            {m.away.name} <OddsChip odds={m.odds.awayOdds} />
          </span>
          <span className="chip mt-1 bg-panel-2 text-[10px] text-muted">{m.league}</span>
        </span>
        <span className="text-right text-sm font-semibold tabular md:text-left">
          {formatTime(m.time, timezone)}
          {m.status === 1 && <span className="ml-1 chip bg-under/20 text-[10px] text-under">LIVE</span>}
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
                <span className="font-semibold tabular text-warn">{s.matches}</span>
              </span>
              <span className="flex items-center">
                {label("Sweep")}
                <Pct r={s.sweep} neutral />
              </span>
              <span className="flex items-center">
                {label("O18.5")}
                <Pct r={s.firstSetOver} />
              </span>
              <span className="flex items-center">
                {label("OT")}
                <span className="tabular text-warn">
                  {s.overtimePerMatch ?? "–"} · {s.overtimeSets.pct ?? "–"}%
                </span>
              </span>
            </span>
            <span className="col-span-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs md:col-span-1 md:grid-cols-1">
              <span className="flex items-center">
                {label("O/U")}
                <span className="tabular text-text">
                  {s.over.n}/{s.over.of - s.over.n} · <Pct r={s.over} />
                </span>
              </span>
              <span className="flex items-center">
                {label("Line")}
                <span className="tabular text-muted">{m.line}</span>
              </span>
              <span className="flex items-center">
                {label("Split")}
                <Pct r={s.split} />
              </span>
              <span className="flex items-center">
                {label("5-set")}
                <Pct r={s.fiveSets} neutral />
              </span>
            </span>
          </>
        )}
        <span className="col-span-2 flex items-center gap-2 md:col-span-1 md:flex-col md:items-stretch md:gap-1" title={m.edge ? `EDGE ${m.edge.side}: H2H ${m.edge.hitRate}% vs bookmaker ${m.edge.implied}%` : "EDGE needs the bookmaker's line and 5+ meetings"}>
          <span className="h-1.5 w-full overflow-hidden rounded-full bg-line">
            {m.edge && <span className={`block h-full rounded-full ${m.edge.edge >= 10 ? "bg-over" : m.edge.edge >= 5 ? "bg-lime-400" : "bg-warn"}`} style={{ width: `${Math.min(100, m.edge.edge * 3)}%` }} />}
          </span>
          <span className="shrink-0 text-center text-xs tabular text-muted">{m.edge ? `${m.edge.edge}% ${m.edge.side === "OVER" ? "O" : "U"}` : "—"}</span>
        </span>
      </button>
    </li>
  );
}
