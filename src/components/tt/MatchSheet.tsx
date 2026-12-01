"use client";

import { useEffect, useMemo, useState } from "react";
import { DateTime } from "luxon";
import { BellPlus, Check, ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import type { TtMatch, TtMatchDetail } from "@/lib/tt/queries";
import {
  SET_SCORES,
  correctScores,
  moneyline,
  rollingWindows,
  spreadStats,
  summarize,
  totalPoints,
  type H2HMatch,
  type Rate,
} from "@/lib/tt/h2h";
import { api } from "@/lib/client-api";
import { useSettings } from "../SettingsProvider";

const HISTORY_PAGE = 20;

/** The full H2H of one match: everything works out again in the browser as the sliders move. */
export function MatchSheet({ match, onClose, onPrev, onNext }: { match: TtMatch; onClose: () => void; onPrev: (() => void) | null; onNext: (() => void) | null }) {
  const { settings } = useSettings();
  const [detail, setDetail] = useState<TtMatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState(match.line);
  const [winSide, setWinSide] = useState<"a" | "b">("a");
  const [spreadSide, setSpreadSide] = useState<"a" | "b">("a");
  const [spread, setSpread] = useState(-3.5);
  const [historyShown, setHistoryShown] = useState(HISTORY_PAGE);

  useEffect(() => {
    let live = true;
    api<TtMatchDetail>(`/api/tt/matches/${match.id}`)
      .then((d) => live && setDetail(d))
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [match.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && onPrev && !(e.target instanceof HTMLInputElement)) onPrev();
      else if (e.key === "ArrowRight" && onNext && !(e.target instanceof HTMLInputElement)) onNext();
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose, onPrev, onNext]);

  const h2h = useMemo(() => detail?.h2h ?? [], [detail]);
  const a = match.home.name;
  const b = match.away.name;
  const s = useMemo(() => summarize(h2h, line), [h2h, line]);
  const start = DateTime.fromISO(match.time).setZone(settings.timezone);

  return (
    <div className="fixed inset-0 z-[90] flex justify-end bg-black/70 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`${a} vs ${b}`} onClick={onClose}>
      <div className="flex h-full w-full max-w-xl flex-col overflow-y-auto border-l border-line bg-bg p-4 shadow-2xl sm:p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold">
              {a} <span className="font-normal text-muted">vs</span> {b}
            </h2>
            <p className="mt-0.5 flex items-center gap-2 text-xs text-muted">
              <span className="chip bg-panel-2">{match.league}</span>
              {start.toFormat("ccc d LLL, h:mm a")} {start.toFormat("ZZZZ")}
            </p>
          </div>
          <div className="flex shrink-0 gap-1">
            <IconButton label="Previous match" disabled={!onPrev} onClick={() => onPrev?.()}>
              <ChevronLeft className="h-4 w-4" />
            </IconButton>
            <IconButton label="Next match" disabled={!onNext} onClick={() => onNext?.()}>
              <ChevronRight className="h-4 w-4" />
            </IconButton>
            <IconButton label="Close" onClick={onClose}>
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        </div>

        <AddAlarm match={match} h2h={h2h} line={line} />

        {error && <p className="mt-4 rounded-lg bg-under/10 px-3 py-2 text-sm text-under">{error}</p>}
        {!detail && !error && (
          <p className="mt-8 flex items-center justify-center gap-2 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading the head-to-head…
          </p>
        )}
        {detail && h2h.length === 0 && <p className="card mt-4 px-4 py-8 text-center text-sm text-muted">These two haven&apos;t met in the stored history yet.</p>}

        {detail && h2h.length > 0 && (
          <div className="mt-4 flex flex-col gap-5">
            <Section title="Head-to-head">
              <div className="card p-4">
                <p className="text-center text-4xl font-bold tabular">
                  <span className="text-over">{s.aWins}</span> <span className="text-muted">–</span> <span className="text-under">{s.bWins}</span>
                </p>
                <p className="text-center text-[11px] text-muted">
                  {a} – {b}
                </p>
                <Toggle a={a} b={b} value={winSide} onChange={setWinSide} />
                <div className="mt-3 flex items-center justify-between text-sm">
                  <span className="text-muted">Win rate — {winSide === "a" ? a : b}</span>
                  <Ring pct={s.matches ? Math.round(((winSide === "a" ? s.aWins : s.bWins) / s.matches) * 100) : null} />
                </div>
                <dl className="mt-3 divide-y divide-line text-sm">
                  <Row label="Total matches" value={String(s.matches)} />
                  <Row label="Last played" value={s.lastTime ? DateTime.fromISO(s.lastTime).setZone(settings.timezone).toFormat("dd.MM.yyyy") : "–"} />
                  <Row label="Last match points" value={s.lastPoints === null ? "–" : String(s.lastPoints)} tone="text-warn" />
                </dl>
              </div>
            </Section>

            <Section title="Key stats — all meetings">
              <div className="card p-3">
                <div className="flex items-center gap-3">
                  <span>
                    <span className="label">Line</span>
                    <span className="block text-2xl font-semibold tabular">{line}</span>
                  </span>
                  <span className="text-[11px] text-muted tabular">{match.line - 8}</span>
                  <input
                    type="range"
                    min={match.line - 8}
                    max={match.line + 8}
                    step={1}
                    value={line}
                    onChange={(e) => setLine(Number(e.target.value))}
                    className="min-w-0 flex-1 accent-amber-400"
                    aria-label="Total points line"
                  />
                  <span className="text-[11px] text-muted tabular">{match.line + 8}</span>
                </div>
                {match.odds.totalLine !== null && line !== match.odds.totalLine && (
                  <button className="mt-1 text-[11px] text-accent hover:underline" onClick={() => setLine(match.odds.totalLine!)}>
                    Back to the bookmaker&apos;s line ({match.odds.totalLine})
                  </button>
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <StatCard title={`O/U ${line}`} rate={s.over} sub={`${s.over.n} over · ${s.over.of - s.over.n} under`} />
                <StatCard title="O18.5 first set" rate={s.firstSetOver} sub={`${s.firstSetOver.n} over · ${s.firstSetOver.of - s.firstSetOver.n} under`} />
                <StatCard title="Sweep rate" rate={s.sweep} sub={`${s.sweep.n} of ${s.sweep.of} matches`} plain />
                <StatCard title="Split rate" rate={s.split} sub={`${s.split.n} of ${s.split.of} matches (1-1 after two sets)`} plain />
              </div>
              {match.edge && (
                <p className="mt-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-muted">
                  <span className={`font-semibold ${match.edge.edge >= 5 ? "text-over" : "text-warn"}`}>
                    EDGE {match.edge.edge}% {match.edge.side}
                  </span>{" "}
                  at the bookmaker&apos;s {match.odds.totalLine}: the {match.edge.side === "OVER" ? "over" : "under"} hit {match.edge.hitRate}% of meetings, the odds give it {match.edge.implied}% (margin removed).
                </p>
              )}
              <p className="mt-1 text-[11px] text-muted">Moving the line works out every O/U figure on this sheet again. Average {s.avgPoints ?? "–"} points.</p>
            </Section>

            <Section title="Rolling windows">
              <Windows h2h={h2h} line={line} />
              <p className="mt-1 text-[11px] text-muted">Most recent meetings first.</p>
            </Section>

            <Section title="Spread adjuster">
              <SpreadAdjuster h2h={h2h} a={a} b={b} side={spreadSide} setSide={setSpreadSide} spread={spread} setSpread={setSpread} />
            </Section>

            <Section title="Correct score predictor">
              <CorrectScores h2h={h2h} a={a} b={b} />
            </Section>

            <Section title="Moneyline analysis">
              <Moneyline h2h={h2h} match={match} a={a} b={b} />
            </Section>

            <Section title="Match history">
              <ul className="flex flex-col gap-2">
                {h2h.slice(0, historyShown).map((m) => (
                  <HistoryItem key={m.id} m={m} a={a} b={b} line={line} timezone={settings.timezone} />
                ))}
              </ul>
              {h2h.length > historyShown && (
                <button className="btn-ghost mt-2 w-full" onClick={() => setHistoryShown((n) => n + HISTORY_PAGE)}>
                  Show more ({h2h.length - historyShown} older)
                </button>
              )}
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}

function IconButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="grid h-8 w-8 place-items-center rounded-full border border-line bg-panel-2 text-text hover:bg-line disabled:opacity-30">
      {children}
    </button>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex justify-between py-2">
      <dt className="font-medium">{label}</dt>
      <dd className={`font-semibold tabular ${tone ?? ""}`}>{value}</dd>
    </div>
  );
}

function Toggle({ a, b, value, onChange }: { a: string; b: string; value: "a" | "b"; onChange: (v: "a" | "b") => void }) {
  return (
    <div className="mt-3 grid grid-cols-2 rounded-lg border border-line bg-panel-2 p-0.5 text-sm" role="radiogroup">
      {(["a", "b"] as const).map((s) => (
        <button key={s} type="button" role="radio" aria-checked={value === s} onClick={() => onChange(s)} className={`truncate rounded-md px-2 py-1 font-semibold ${value === s ? "bg-bg text-text" : "text-muted hover:text-text"}`}>
          {s === "a" ? a : b}
        </button>
      ))}
    </div>
  );
}

/** A small progress ring with the percentage in it. */
function Ring({ pct, tone = "stroke-warn" }: { pct: number | null; tone?: string }) {
  const r = 16;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative grid h-11 w-11 place-items-center">
      <svg viewBox="0 0 40 40" className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx="20" cy="20" r={r} fill="none" className="stroke-line" strokeWidth="3.5" />
        <circle cx="20" cy="20" r={r} fill="none" className={tone} strokeWidth="3.5" strokeLinecap="round" strokeDasharray={`${((pct ?? 0) / 100) * c} ${c}`} />
      </svg>
      <span className="text-[11px] font-semibold tabular">{pct === null ? "–" : `${pct}%`}</span>
    </span>
  );
}

function pctTone(pct: number | null) {
  return pct === null ? "text-muted" : pct >= 55 ? "text-over" : pct <= 45 ? "text-under" : "text-warn";
}

function StatCard({ title, rate, sub, plain }: { title: string; rate: Rate; sub: string; plain?: boolean }) {
  return (
    <div className="card p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{title}</p>
      <p className={`mt-1 text-3xl font-bold tabular ${plain ? "text-text" : pctTone(rate.pct)}`}>{rate.pct === null ? "–" : `${rate.pct}%`}</p>
      <p className="text-[11px] text-muted">{sub}</p>
    </div>
  );
}

function Windows({ h2h, line }: { h2h: H2HMatch[]; line: number }) {
  const rows = useMemo(() => rollingWindows(h2h, line), [h2h, line]);
  const cell = (r: Rate) => (
    <td className="px-2 py-2 text-right tabular">
      <span className={`font-semibold ${r.pct !== null && r.pct >= 60 ? "text-text" : "text-muted"}`}>{r.pct === null ? "–" : `${r.pct}%`}</span>
      <span className="ml-1 text-[10px] text-muted">
        ({r.n}/{r.of})
      </span>
    </td>
  );
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left text-[10px] uppercase tracking-wide text-muted">
          <tr>
            <th className="px-2 py-2 font-medium">Window</th>
            <th className="px-2 py-2 text-right font-medium">O/U {line}</th>
            <th className="px-2 py-2 text-right font-medium">Avg pts</th>
            <th className="px-2 py-2 text-right font-medium">Sweep</th>
            <th className="px-2 py-2 text-right font-medium">Split</th>
            <th className="px-2 py-2 text-right font-medium">O18.5 S1</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((w) => (
            <tr key={w.size}>
              <td className="px-2 py-2 font-semibold text-warn">
                L{w.size} <span className="font-normal text-muted">({w.n})</span>
              </td>
              {cell(w.over)}
              <td className="px-2 py-2 text-right tabular">{w.avgPoints ?? "–"}</td>
              {cell(w.sweep)}
              {cell(w.split)}
              {cell(w.firstSetOver)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SpreadAdjuster({
  h2h,
  a,
  b,
  side,
  setSide,
  spread,
  setSpread,
}: {
  h2h: H2HMatch[];
  a: string;
  b: string;
  side: "a" | "b";
  setSide: (s: "a" | "b") => void;
  spread: number;
  setSpread: (n: number) => void;
}) {
  const r = useMemo(() => spreadStats(h2h, side, spread), [h2h, side, spread]);
  const name = side === "a" ? a : b;
  const max = Math.max(1, ...r.buckets.map((x) => x.n));
  return (
    <div className="card p-3">
      <Toggle a={a} b={b} value={side} onChange={setSide} />
      <div className="mt-3 flex items-center gap-3">
        <span className="w-16">
          <span className="label">Spread</span>
          <span className={`block text-2xl font-semibold tabular ${spread < 0 ? "text-under" : "text-over"}`}>
            {spread > 0 ? "+" : ""}
            {spread}
          </span>
          <span className="text-[10px] text-muted">pts</span>
        </span>
        <span className="text-[11px] text-muted">-15.5</span>
        <input type="range" min={-15.5} max={15.5} step={1} value={spread} onChange={(e) => setSpread(Number(e.target.value))} className="min-w-0 flex-1 accent-amber-400" aria-label="Points spread" />
        <span className="text-[11px] text-muted">+15.5</span>
      </div>
      <div className="mt-3 flex items-center justify-between rounded-lg bg-panel-2 px-3 py-2">
        <span className="text-sm">
          <span className="font-semibold">
            {name} ({spread > 0 ? "+" : ""}
            {spread} pts) covers
          </span>
          <span className="block text-xs text-muted">
            {r.covers.n} covers of {r.covers.of} matches{r.pushes ? ` · ${r.pushes} push${r.pushes === 1 ? "" : "es"}` : ""} · Avg margin{" "}
            <span className={r.avgMargin !== null && r.avgMargin >= 0 ? "text-over" : "text-under"}>
              {r.avgMargin !== null && r.avgMargin > 0 ? "+" : ""}
              {r.avgMargin ?? "–"}
            </span>
          </span>
        </span>
        <Ring pct={r.covers.pct} tone={r.covers.pct !== null && r.covers.pct >= 50 ? "stroke-over" : "stroke-under"} />
      </div>
      <p className="mt-3 text-[11px] text-muted">Point margin of {name} ({r.covers.of} matches)</p>
      <ul className="mt-1 flex flex-col gap-1.5">
        {r.buckets.map((x) => {
          const tone = x.covers === "yes" ? "bg-over" : x.covers === "no" ? "bg-under" : "bg-muted";
          return (
            <li key={x.label} className="grid grid-cols-[5.5rem_minmax(0,1fr)_2rem_1rem] items-center gap-2 text-xs">
              <span className={x.covers === "yes" ? "text-over" : x.covers === "no" ? "text-under" : "text-muted"}>{x.label}</span>
              <span className="h-1.5 overflow-hidden rounded-full bg-line">
                <span className={`block h-full rounded-full ${tone}`} style={{ width: `${(x.n / max) * 100}%` }} />
              </span>
              <span className="text-right tabular">{x.n}</span>
              <span className={x.covers === "yes" ? "text-over" : x.covers === "no" ? "text-under" : "text-muted"}>{x.covers === "yes" ? "✓" : x.covers === "no" ? "✗" : "~"}</span>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[11px] text-muted">The margin is points won minus points lost over the whole match. Negative spread = favourite, positive = underdog.</p>
    </div>
  );
}

function CorrectScores({ h2h, a, b }: { h2h: H2HMatch[]; a: string; b: string }) {
  const c = useMemo(() => correctScores(h2h), [h2h]);
  const col = (side: "a" | "b", name: string, tone: string) => (
    <div className="flex flex-col gap-1.5">
      <p className={`text-center text-sm font-semibold ${tone}`}>{name}</p>
      {SET_SCORES.map((score) => {
        const n = (side === "a" ? c.a : c.b)[score];
        const top = c.top?.side === side && c.top.score === score;
        return (
          <div key={score} className={`flex items-center justify-between rounded-lg border px-3 py-2 text-sm ${top ? "border-over/60 bg-over/10" : "border-line bg-panel"}`}>
            <span className="font-semibold">{score}</span>
            <span className="tabular">
              <span className={`font-semibold ${top ? "text-over" : ""}`}>{n}</span>
              <span className="text-muted">/{c.of}</span> <span className={top ? "text-over" : "text-muted"}>({c.of ? Math.round((n / c.of) * 100) : 0}%)</span>
            </span>
          </div>
        );
      })}
    </div>
  );
  return (
    <div className="card p-3">
      <div className="grid grid-cols-2 gap-3">
        {col("a", a, "text-warn")}
        {col("b", b, "text-under")}
      </div>
      <p className="mt-2 text-[11px] text-muted">Out of {c.of} meetings with a recorded score. The highlighted score is the most common result.</p>
    </div>
  );
}

function Moneyline({ h2h, match, a, b }: { h2h: H2HMatch[]; match: TtMatch; a: string; b: string }) {
  const ml = useMemo(() => moneyline(h2h, match.odds), [h2h, match.odds]);
  if (ml.a === null) return <p className="card px-3 py-4 text-sm text-muted">Not enough to go on yet.</p>;
  return (
    <div className="card p-3">
      <div className="flex items-center gap-2 text-sm font-semibold tabular">
        <span className="w-10 text-warn">{ml.a}%</span>
        <span className="flex h-2.5 flex-1 overflow-hidden rounded-full">
          <span className="bg-warn" style={{ width: `${ml.a}%` }} />
          <span className="flex-1 bg-under" />
        </span>
        <span className="w-10 text-right text-under">{100 - ml.a}%</span>
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted">
        <span>{a}</span>
        <span>{b}</span>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-line pt-3 text-xs">
        <span className="uppercase tracking-wide text-muted">Last 5 for {a}</span>
        <span className="flex gap-1">
          {ml.lastFive.map((r, i) => (
            <span key={i} className={`grid h-6 w-6 place-items-center rounded font-bold ${r === "W" ? "bg-over/20 text-over" : "bg-under/20 text-under"}`}>
              {r}
            </span>
          ))}
        </span>
      </div>
      <p className="mt-2 text-[11px] text-muted">
        {a}&apos;s chance from {ml.parts.map((p) => `${p.label.toLowerCase()} (${p.a}%)`).join(", ")}; the bookmaker counts double.
      </p>
    </div>
  );
}

function HistoryItem({ m, a, b, line, timezone }: { m: H2HMatch; a: string; b: string; line: number; timezone: string }) {
  const total = m.aPoints.length ? totalPoints(m) : null;
  const over = total !== null && total > line;
  const aWon = m.aSets > m.bSets;
  const player = (name: string, won: boolean, sets: number, mine: number[], theirs: number[]) => (
    <div className="flex items-center gap-2">
      <span className={`grid h-5 w-5 shrink-0 place-items-center rounded text-[10px] font-bold ${won ? "bg-warn text-slate-950" : "bg-line text-muted"}`}>{won ? "W" : "L"}</span>
      <span className={`min-w-0 flex-1 truncate ${won ? "font-semibold" : "text-muted"}`}>{name}</span>
      <span className="w-4 text-right font-semibold tabular">{sets}</span>
      {mine.map((p, i) => (
        <span key={i} className={`grid h-6 w-7 place-items-center rounded-full text-xs tabular ${p > theirs[i] ? "bg-line font-semibold text-text" : "text-muted"}`}>
          {p}
        </span>
      ))}
    </div>
  );
  return (
    <li className="card p-3 text-sm">
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="text-muted">{DateTime.fromISO(m.time).setZone(timezone).toFormat("dd.MM.yyyy")}</span>
        <span className="flex items-center gap-1.5">
          {total !== null && <span className="chip bg-panel-2 tabular">{total} pts</span>}
          {total !== null && <span className={`chip font-semibold ${over ? "bg-over/15 text-over" : "bg-under/15 text-under"}`}>{over ? "OVER" : "UNDER"}</span>}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        {player(a, aWon, m.aSets, m.aPoints, m.bPoints)}
        {player(b, !aWon, m.bSets, m.bPoints, m.aPoints)}
      </div>
    </li>
  );
}

/**
 * Put the match on the dashboard with its alarm: the players, start, league,
 * the O/U at the line on screen (and the pick it points to), like an upload.
 */
function AddAlarm({ match, h2h, line }: { match: TtMatch; h2h: H2HMatch[]; line: number }) {
  const { settings } = useSettings();
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  const add = async () => {
    const s = summarize(h2h, line);
    const pick = s.over.pct === null || s.over.pct === 50 ? null : s.over.pct > 50 ? "OVER" : "UNDER";
    const pickOdds = pick === "OVER" ? match.odds.overOdds : pick === "UNDER" ? match.odds.underOdds : null;
    const send = (allowSimilar: boolean) =>
      api<{ results: { status: string; message?: string }[] }>("/api/matches", {
        method: "POST",
        json: {
          matches: [
            {
              player1: match.home.name,
              player2: match.away.name,
              competition: match.league,
              startsAt: match.time,
              timezone: settings.timezone,
              reminderMinutes: settings.defaultReminderMinutes,
              screenshotIds: [],
              allowSimilar,
              playType: "PERSONAL",
              selection: pick,
              pointsLine: pick ? line : null,
              ouStats: s.over.of ? `${s.over.n}/${s.over.of - s.over.n}` : null,
              ouHitRate: s.over.pct,
              edge: match.edge && match.edge.side === pick && line === match.odds.totalLine ? match.edge.edge : null,
              stakeUnits: null,
              odds: pickOdds ?? (settings.useAverageOdds ? settings.averageOdds : null),
            },
          ],
        },
      });
    setState({ busy: true });
    try {
      let r = (await send(false)).results[0];
      if (r.status === "similar" && window.confirm(`${r.message}\n\nAdd it anyway?`)) r = (await send(true)).results[0];
      if (r.status === "created") setState({ busy: false, done: `Alarm set ${settings.defaultReminderMinutes} min before${pick ? ` · ${pick} ${line}` : ""}` });
      else setState({ busy: false, error: r.message ?? "Couldn't add it." });
    } catch (err) {
      setState({ busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
  return (
    <div className="mt-3">
      <button type="button" className="btn w-full bg-amber-400 py-2.5 font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-60" disabled={state.busy || Boolean(state.done)} onClick={() => void add()}>
        {state.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : state.done ? <Check className="h-4 w-4" /> : <BellPlus className="h-4 w-4" />}
        {state.done ? "Added to your dashboard" : "Add alarm"}
      </button>
      {state.done && <p className="mt-1 text-center text-[11px] text-over">{state.done}</p>}
      {state.error && <p className="mt-1 text-center text-[11px] text-under">{state.error}</p>}
      {!state.done && !state.error && <p className="mt-1 text-center text-[11px] text-muted">Uses the O/U at the line below as the pick (a personal play).</p>}
    </div>
  );
}
