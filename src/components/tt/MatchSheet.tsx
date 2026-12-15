"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DateTime } from "luxon";
import { BellPlus, Check, ChevronLeft, ChevronRight, Loader2, Minus, Plus, X } from "lucide-react";
import type { TtMatch, TtMatchDetail } from "@/lib/tt/queries";
import {
  DEFAULT_LINE,
  LINE_MAX,
  LINE_MIN,
  SET_SCORES,
  correctScores,
  edge,
  edgeTone,
  type EdgeResult,
  inPeriod,
  moneyline,
  rollingWindows,
  spreadStats,
  summarize,
  totalPoints,
  type H2HMatch,
  type Period,
  type Rate,
} from "@/lib/tt/h2h";
import { sweepNote } from "@/lib/tt/bot-alarm";
import { BOT_RULE, PART_NAMES, SUPPORT_NAMES, SWEEP_RULE, SWEEP_STREAK_RULE, botHoldsAt, botPlay, checkSide, closestSide, unitsAt, limitText, pools, sweepLabel, sweepPlayFrom, sweepSides, sweepWhy, todayH2H, withToday, type BotPlay, type PlayerForm, type SideCheck } from "@/lib/tt/bot";
import { api } from "@/lib/client-api";
import { useSettings } from "../SettingsProvider";

const HISTORY_PAGE = 20;
/** How long the sheet takes to slide in or out (keep in step with duration-300 below). */
const SLIDE_MS = 300;

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The sheet of one game. On a computer it slides in from the right over a
 * fading background; on a phone it rises from the bottom and can be dragged
 * down by its handle to close. Closing slides it back out. ‹ › slide the
 * content sideways to the previous / next game. No motion when the device
 * asks for reduced motion.
 */
export function MatchSheet({
  match,
  preset,
  onClose,
  onPrev,
  onNext,
}: {
  match: TtMatch;
  /** The H2H already loaded (a game looked up by hand): nothing to fetch. */
  preset?: TtMatchDetail;
  onClose: () => void;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
}) {
  const [entered, setEntered] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [dir, setDir] = useState<"prev" | "next" | null>(null);
  const [drag, setDrag] = useState<{ start: number; dy: number } | null>(null);

  useEffect(() => {
    const r = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(r);
  }, []);

  const close = useCallback(() => {
    setDrag(null);
    setLeaving(true);
    window.setTimeout(onClose, reducedMotion() ? 0 : SLIDE_MS);
  }, [onClose]);
  const goPrev = useCallback(() => {
    if (!onPrev) return;
    setDir("prev");
    onPrev();
  }, [onPrev]);
  const goNext = useCallback(() => {
    if (!onNext) return;
    setDir("next");
    onNext();
  }, [onNext]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.target instanceof HTMLInputElement) return;
      else if (e.key === "ArrowLeft") goPrev();
      else if (e.key === "ArrowRight") goNext();
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [close, goPrev, goNext]);

  const visible = entered && !leaving;
  // Phone: drag the handle down; let go past 100 px to close, else it springs back.
  const onHandleDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ start: e.clientY, dy: 0 });
  };
  const onHandleMove = (e: React.PointerEvent) => drag && setDrag({ ...drag, dy: Math.max(0, e.clientY - drag.start) });
  const onHandleUp = () => {
    if (!drag) return;
    if (drag.dy > 100) close();
    else setDrag(null);
  };

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label={`${match.home.name} vs ${match.away.name}`}>
      <div className={`absolute inset-0 bg-black/70 backdrop-blur-sm transition-opacity duration-300 motion-reduce:transition-none ${visible ? "opacity-100" : "opacity-0"}`} onClick={close} />
      <div
        style={drag && drag.dy > 0 ? { translate: `0 ${drag.dy}px` } : undefined}
        className={`absolute inset-x-0 bottom-0 flex h-[92dvh] flex-col rounded-t-2xl border-t border-line bg-bg shadow-2xl shadow-black/60 sm:inset-x-auto sm:inset-y-0 sm:right-0 sm:h-full sm:w-full sm:max-w-xl sm:rounded-none sm:border-l sm:border-t-0 ${
          drag ? "" : "transition-[translate] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none"
        } ${visible ? "translate-y-0 sm:translate-x-0" : "translate-y-full sm:translate-x-full sm:translate-y-0"}`}
      >
        <div
          className="flex shrink-0 cursor-grab touch-none justify-center pb-1 pt-2.5 active:cursor-grabbing sm:hidden"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={onHandleUp}
          aria-hidden="true"
        >
          <span className="h-1.5 w-10 rounded-full bg-line" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <SheetContent key={match.id} match={match} preset={preset} dir={dir} onClose={close} onPrev={onPrev ? goPrev : null} onNext={onNext ? goNext : null} />
        </div>
      </div>
    </div>
  );
}

const PERIODS: { id: Period; label: (year: number) => string }[] = [
  { id: "all", label: () => "All time" },
  { id: "year", label: (year) => String(year) },
  { id: "6m", label: () => "Last 6 months" },
];

/** One game's numbers: everything works out again in the browser as the period, line and spread change. */
function SheetContent({
  match,
  preset,
  dir,
  onClose,
  onPrev,
  onNext,
}: {
  match: TtMatch;
  preset?: TtMatchDetail;
  dir: "prev" | "next" | null;
  onClose: () => void;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
}) {
  const { settings } = useSettings();
  const tz = settings.timezone;
  const [detail, setDetail] = useState<TtMatchDetail | null>(preset ?? null);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<Period>("all");
  const [line, setLine] = useState(DEFAULT_LINE);
  const [winSide, setWinSide] = useState<"a" | "b">("a");
  const [spreadSide, setSpreadSide] = useState<"a" | "b">("a");
  const [spread, setSpread] = useState(-3.5);
  const [historyShown, setHistoryShown] = useState(HISTORY_PAGE);

  useEffect(() => {
    if (preset) return;
    let live = true;
    api<TtMatchDetail>(`/api/tt/matches/${match.id}`)
      .then((d) => live && setDetail(d))
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [match.id, preset]);

  const all = useMemo(() => detail?.h2h ?? [], [detail]);
  const year = DateTime.now().setZone(tz).year;
  const counts = useMemo(() => Object.fromEntries(PERIODS.map((p) => [p.id, inPeriod(all, p.id, tz).length])) as Record<Period, number>, [all, tz]);
  const h2h = useMemo(() => inPeriod(all, period, tz), [all, period, tz]);
  const s = useMemo(() => summarize(h2h, line), [h2h, line]);
  const periodEdge = useMemo(() => edge(h2h, line), [h2h, line]);
  // The bot rule always uses every meeting stored, whatever period is picked.
  const at = useMemo(() => new Date(match.time), [match.time]);
  const bot = useMemo(() => (detail ? withToday(botPlay(all, at), match.favourite, todayH2H(all, at)) : match.bot), [detail, all, at, match.bot, match.favourite]);
  // The checks at the line set (so moving it shows what changes), or what a non-bot-play is missing.
  const lineCheck = useMemo(() => (bot ? checkSide(pools(all, at), bot.pick, line) : null), [bot, all, at, line]);
  const closest = useMemo(() => (bot ? null : closestSide(all, at)), [bot, all, at]);
  // The stake at the line set: 1.5U only while it still scores 78+ there.
  const stake = bot ? unitsAt(bot, lineCheck) : null;
  const a = match.home.name;
  const b = match.away.name;
  const start = DateTime.fromISO(match.time).setZone(tz);
  const setLineClamped = (n: number) => setLine(Math.min(LINE_MAX, Math.max(LINE_MIN, n)));
  const slide = dir === "next" ? "animate-[sheet-from-right_.3s_cubic-bezier(.2,.8,.2,1)]" : dir === "prev" ? "animate-[sheet-from-left_.3s_cubic-bezier(.2,.8,.2,1)]" : "animate-[sheet-fade-up_.4s_cubic-bezier(.2,.8,.2,1)_.06s_both]";

  return (
    <div className={`p-4 pt-2 motion-reduce:animate-none sm:p-5 ${slide}`}>
      <div className="sticky top-0 z-10 -mx-4 bg-bg/95 px-4 pb-3 pt-2 backdrop-blur sm:-mx-5 sm:px-5 sm:pt-0">
        <div className="flex items-start justify-between gap-2 pt-1 sm:pt-5">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold">
              {a} <span className="font-normal text-muted">vs</span> {b}
            </h2>
            <p className="mt-0.5 flex items-center gap-2 text-xs text-muted">
              <span className="chip bg-panel-2">{match.league}</span>
              {start.toFormat("ccc d LLL, h:mm a")} {start.toFormat("ZZZZ")}
            </p>
            {(match.form.home.played > 0 || match.form.away.played > 0) && (
              <p className="mt-1 text-[11px] text-muted">
                Today: {match.home.name} <TodayForm form={match.form.home} /> · {match.away.name} <TodayForm form={match.form.away} />
                {match.today.played > 0 && (
                  <>
                    {" "}
                    · met {match.today.played}× today ({match.today.home}-{match.today.away})
                  </>
                )}
              </p>
            )}
          </div>
          <div className="flex shrink-0 gap-1">
            <IconButton label="Previous game" disabled={!onPrev} onClick={() => onPrev?.()}>
              <ChevronLeft className="h-4 w-4" />
            </IconButton>
            <IconButton label="Next game" disabled={!onNext} onClick={() => onNext?.()}>
              <ChevronRight className="h-4 w-4" />
            </IconButton>
            <IconButton label="Close" onClick={onClose}>
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        </div>
        {detail && all.length > 0 && (
          <div className="mt-3 grid grid-cols-3 rounded-lg border border-line bg-panel p-0.5 text-xs" role="radiogroup" aria-label="Meetings to count">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={period === p.id}
                onClick={() => setPeriod(p.id)}
                className={`rounded-md px-2 py-1.5 transition-colors ${period === p.id ? "bg-panel-2 font-semibold text-text shadow" : "text-muted hover:text-text"}`}
              >
                {p.label(year)} <span className="tabular text-muted">({counts[p.id]})</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {detail && all.length > 0 && <BotCheck match={match} bot={bot} stake={stake ?? 0} lineCheck={lineCheck} closest={closest} line={line} setLine={setLineClamped} />}

      <AddAlarm match={match} h2h={h2h} all={all} bot={bot} stake={stake ?? 0} line={line} />

      {detail && all.length > 0 && <SweepCheck match={match} all={all} at={at} />}

      {error && <p className="mt-4 rounded-lg bg-under/10 px-3 py-2 text-sm text-under">{error}</p>}
      {!detail && !error && <SheetSkeleton />}
      {detail && all.length === 0 && <p className="card mt-4 px-4 py-8 text-center text-sm text-muted">These two haven&apos;t met in the stored history yet.</p>}
      {detail && all.length > 0 && h2h.length === 0 && (
        <p className="card mt-4 px-4 py-8 text-center text-sm text-muted">No meetings {period === "year" ? `in ${year}` : "in the last 6 months"} - pick All time.</p>
      )}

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
                <Row label="Last played" value={s.lastTime ? DateTime.fromISO(s.lastTime).setZone(tz).toFormat("dd.MM.yyyy") : "–"} />
                <Row label="Last match points" value={s.lastPoints === null ? "–" : String(s.lastPoints)} tone="text-warn" />
              </dl>
            </div>
          </Section>

          <Section title={`Key stats — ${period === "all" ? "all meetings" : period === "year" ? `${year} meetings` : "last 6 months"}`}>
            <div className="card p-3">
              <div className="flex items-center gap-2">
                <span className="w-16 shrink-0">
                  <span className="label">Line</span>
                  <span className="block text-2xl font-semibold tabular">{line}</span>
                </span>
                <IconButton label="Line down 1" disabled={line <= LINE_MIN} onClick={() => setLineClamped(line - 1)}>
                  <Minus className="h-3.5 w-3.5" />
                </IconButton>
                <input
                  type="range"
                  min={LINE_MIN}
                  max={LINE_MAX}
                  step={1}
                  value={line}
                  onChange={(e) => setLineClamped(Number(e.target.value))}
                  className="min-w-0 flex-1 accent-amber-400"
                  aria-label="Total points line"
                />
                <IconButton label="Line up 1" disabled={line >= LINE_MAX} onClick={() => setLineClamped(line + 1)}>
                  <Plus className="h-3.5 w-3.5" />
                </IconButton>
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                <span className="tabular">
                  {LINE_MIN} – {LINE_MAX}
                </span>
                <span className="flex gap-3">
                  {line !== DEFAULT_LINE && (
                    <button className="text-accent hover:underline" onClick={() => setLine(DEFAULT_LINE)}>
                      Reset to {DEFAULT_LINE}
                    </button>
                  )}
                </span>
              </div>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <StatCard title={`O/U ${line}`} rate={s.over} sub={`${s.over.n} over · ${s.over.of - s.over.n} under`} />
              <StatCard title="O18.5 first set" rate={s.firstSetOver} sub={`${s.firstSetOver.n} over · ${s.firstSetOver.of - s.firstSetOver.n} under`} />
              <StatCard title="Sweep rate" rate={s.sweep} sub={`${s.sweep.n} of ${s.sweep.of} matches`} plain />
              <StatCard title="Split rate" rate={s.split} sub={`${s.split.n} of ${s.split.of} matches (1-1 after two sets)`} plain />
            </div>
            {periodEdge && <EdgeBreakdown e={periodEdge} line={line} />}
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
                <HistoryItem key={m.id} m={m} a={a} b={b} line={line} timezone={tz} />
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
  );
}

/** Grey shapes in the sheet's layout while the head-to-head loads. */
function SheetSkeleton() {
  const block = "animate-pulse rounded-xl bg-panel motion-reduce:animate-none";
  return (
    <div className="mt-4 flex flex-col gap-3" aria-label="Loading the head-to-head" role="status">
      <div className={`${block} h-40`} />
      <div className={`${block} h-16`} />
      <div className="grid grid-cols-2 gap-2">
        <div className={`${block} h-24`} />
        <div className={`${block} h-24`} />
        <div className={`${block} h-24`} />
        <div className={`${block} h-24`} />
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
      {/* Red under 30%, green at 70% or more, plain in between. */}
      <span className={`font-semibold ${r.pct === null ? "text-muted" : r.pct < 30 ? "text-under" : r.pct >= 70 ? "text-over" : "text-text"}`}>{r.pct === null ? "–" : `${r.pct}%`}</span>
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

/** How the score is made: each window's O/U % and weight, then the supporting stats' points. */
function Checks({ check }: { check: SideCheck }) {
  const side = check.pick === "OVER" ? "over" : "under";
  return (
    <div className="mt-2 flex flex-col gap-1.5 text-[11px]">
      <div className="flex flex-wrap items-center gap-1.5">
        {check.parts.map((p) => (
          <span
            key={p.part}
            className={`rounded-md px-1.5 py-0.5 tabular ${p.rate === null ? "bg-panel-2 text-muted" : p.rate >= BOT_RULE.minScore ? "bg-over/15 text-over" : "bg-panel-2 text-text"}`}
            title={`${PART_NAMES[p.part]}: ${p.n} meetings, counts ${p.weight} of 100`}
          >
            {PART_NAMES[p.part]} {p.rate ?? "–"}% <span className="opacity-60">×{p.weight}</span>
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {check.support.map((x) => (
          <span
            key={x.stat}
            className={`rounded-md px-1.5 py-0.5 tabular ${x.points > 0 ? "bg-over/15 text-over" : x.points < 0 ? "bg-under/15 text-under" : "bg-panel-2 text-muted"}`}
            title={`${SUPPORT_NAMES[x.stat]} over the past year: ${x.points > 0 ? `good for the ${side}` : x.points < 0 ? `against the ${side}` : "neither"}`}
          >
            {SUPPORT_NAMES[x.stat]} {x.value ?? "–"}% {x.points > 0 ? `+${x.points}` : x.points < 0 ? x.points : ""}
          </span>
        ))}
        <span
          className={`rounded-md px-1.5 py-0.5 tabular ${check.meetingPoints > 0 ? "bg-over/15 text-over" : check.meetingPoints < 0 ? "bg-under/15 text-under" : "bg-panel-2 text-muted"}`}
          title="More meetings, more confidence: 20-24 -4, 25-39 -2, 40-59 0, 60-99 +2, 100+ +4"
        >
          {check.meetings} meetings {check.meetingPoints > 0 ? `+${check.meetingPoints}` : check.meetingPoints < 0 ? check.meetingPoints : ""}
        </span>
        <span className={check.ok ? "font-semibold text-over" : "text-muted"}>
          Score {check.score ?? "–"} (needs {BOT_RULE.minScore}
          {check.meetings < BOT_RULE.minMeetings ? `, and ${BOT_RULE.minMeetings}+ meetings: has ${check.meetings}` : ""}
          {check.yearMeetings < BOT_RULE.minYearMeetings ? `, and ${BOT_RULE.minYearMeetings}+ in the past year: has ${check.yearMeetings}` : ""})
        </span>
      </div>
    </div>
  );
}

/**
 * Is it a bot play, and is it still one at the bookmaker's line? Set the line
 * (it moves the slider below too) to the one the bookmaker shows.
 */
function BotCheck({ match, bot, stake, lineCheck, closest, line, setLine }: { match: TtMatch; bot: BotPlay | null; stake: number; lineCheck: SideCheck | null; closest: SideCheck | null; line: number; setLine: (n: number) => void }) {
  if (!bot) {
    return (
      <div className="mt-3 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-muted">
        <span className="font-semibold text-text">Not a bot play</span>
        {closest ? ` · closest: ${closest.pick} ${BOT_RULE.line}` : " · no meetings with points yet"}
        {closest?.pick === "UNDER" && !BOT_RULE.unders && <span> (unders aren&apos;t bot plays: they lost money after 9 November)</span>}
        {closest && <Checks check={closest} />}
      </div>
    );
  }
  const over = bot.pick === "OVER";
  const holds = botHoldsAt(bot, line);
  const fav = bot.formCut ? (bot.formCut === "home" ? match.home.name : match.away.name) : null;
  const dog = bot.formCut ? (bot.formCut === "home" ? match.away.name : match.home.name) : null;
  return (
    <div className="mt-3 rounded-xl border border-amber-400/40 bg-amber-400/[.07] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <span className="chip bg-amber-400 text-[10px] font-bold text-slate-950">BOT PLAY</span>
          {stake}U {bot.pick}
        </p>
        <p className="text-xs text-amber-200">{limitText(bot.pick, bot.limit)}</p>
      </div>
      <p className="mt-1 text-xs text-muted">
        Still a bot play while the bookmaker&apos;s line is {bot.limit} or {over ? "lower" : "higher"}.
        {` Score ${lineCheck?.score ?? bot.score} at ${line}`}
        {` (needs ${BOT_RULE.minScore}).`}
      </p>
      {fav && dog && (
        <p className="mt-1 text-xs text-warn">
          {dog} (the underdog) has already beaten {fav} {bot.underdogWins}× today, so half stake. A precaution, not proven.
        </p>
      )}
      <div className="mt-2 flex items-center gap-2">
        <span className="text-[11px] text-muted">Bookmaker&apos;s line</span>
        <IconButton label="Line down 1" disabled={line <= LINE_MIN} onClick={() => setLine(line - 1)}>
          <Minus className="h-3.5 w-3.5" />
        </IconButton>
        <span className="w-12 text-center text-lg font-semibold tabular">{line}</span>
        <IconButton label="Line up 1" disabled={line >= LINE_MAX} onClick={() => setLine(line + 1)}>
          <Plus className="h-3.5 w-3.5" />
        </IconButton>
        <span role="status" className={`ml-auto rounded-md px-2 py-1 text-xs font-semibold ${holds ? "bg-over/15 text-over" : "bg-under/15 text-under"}`}>
          {holds ? `Bet ${stake}U ${over ? "O" : "U"}${line}` : `${over ? "Past" : "Below"} ${bot.limit}: skip`}
        </span>
      </div>
      {lineCheck && <Checks check={lineCheck} />}
    </div>
  );
}

/**
 * The sweep bot play (one player 3-0 in 40%+ of 20+ meetings and of the last
 * 10, or on a hot streak: 50%+ of the last 10 and 40%+ of the last 5), or how
 * close it is.
 */
function SweepCheck({ match, all, at }: { match: TtMatch; all: H2HMatch[]; at: Date }) {
  const { settings } = useSettings();
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  const { meetings, sides } = useMemo(() => sweepSides(all, at), [all, at]);
  const play = useMemo(() => sweepPlayFrom(meetings, sides), [meetings, sides]);
  const name = (p: "home" | "away") => (p === "home" ? match.home.name : match.away.name);
  if (!play) {
    const best = [...sides].sort((a, b) => b.rate - a.rate)[0];
    const hottest = [...sides].sort((a, b) => b.recentRate - a.recentRate || b.lastRate - a.lastRate)[0];
    return (
      <p className="mt-3 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-muted">
        <span className="font-semibold text-text">No sweep play</span> · best: {name(best.player)} 3-0 in {best.rate}% of {meetings}, {best.recentRate}% of the last {SWEEP_RULE.recent} (needs {SWEEP_RULE.minRate}%
        and {SWEEP_RULE.minRecentRate}%, {SWEEP_RULE.minMeetings}+ meetings) · hottest: {name(hottest.player)} {hottest.recentRate}% of the last {SWEEP_STREAK_RULE.recent}, {hottest.lastRate}% of the
        last {SWEEP_STREAK_RULE.last} (a streak needs {SWEEP_STREAK_RULE.minRecentRate}% and {SWEEP_STREAK_RULE.minLastRate}%, {SWEEP_STREAK_RULE.minMeetings}+ meetings).
      </p>
    );
  }
  const who = name(play.player);
  const add = async () => {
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
              selection: "SWEEP",
              pointsLine: null,
              ouStats: null,
              ouHitRate: null,
              edge: null,
              stakeUnits: play.units,
              odds: null,
              notes: sweepNote(play, who),
            },
          ],
        },
      });
    setState({ busy: true });
    try {
      let r = (await send(false)).results[0];
      if (r.status === "similar" && window.confirm(`${r.message}\n\nAdd it anyway?`)) r = (await send(true)).results[0];
      if (r.status === "created") setState({ busy: false, done: `Alarm set · ${sweepLabel(play)} ${who}` });
      else setState({ busy: false, error: r.message ?? "Couldn't add it." });
    } catch (err) {
      setState({ busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
  return (
    <div className="mt-3 rounded-xl border border-violet-400/40 bg-violet-500/[.07] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <span className="chip bg-violet-400 text-[10px] font-bold text-slate-950">BOT PLAY</span>
          {sweepLabel(play)} · {who}
        </p>
        <button type="button" className="btn bg-violet-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-violet-300 disabled:opacity-60" disabled={state.busy || Boolean(state.done)} onClick={() => void add()}>
          {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : state.done ? <Check className="h-3.5 w-3.5" /> : <BellPlus className="h-3.5 w-3.5" />}
          {state.done ? "Added" : "Add alarm"}
        </button>
      </div>
      <p className="mt-1 text-xs text-muted">
        {sweepWhy(play, who)}. Added as a personal play, like every sweep.
      </p>
      {state.done && <p className="mt-1 text-[11px] text-over">{state.done}</p>}
      {state.error && <p className="mt-1 text-[11px] text-under">{state.error}</p>}
    </div>
  );
}

/**
 * Put the match on the dashboard with its alarm: the players, start, league,
 * the O/U at the line on screen (and the pick it points to), like an upload.
 */
function AddAlarm({ match, h2h, all, bot, stake, line }: { match: TtMatch; h2h: H2HMatch[]; all: H2HMatch[]; bot: BotPlay | null; stake: number; line: number }) {
  const { settings } = useSettings();
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  // A bot play always goes on as one: at the line set while it holds there, else at
  // its own line (74.5) with how far it holds, so the alarm still says whether to bet. Anything else: personal.
  const asBot = bot !== null;
  const holds = bot !== null && botHoldsAt(bot, line);
  const pickLine = asBot && !holds ? bot.line : line;
  const units = asBot ? (holds ? stake : bot.units) : null;
  const add = async () => {
    const s = summarize(asBot ? all : h2h, pickLine);
    const pick = asBot ? bot.pick : s.over.pct === null || s.over.pct === 50 ? null : s.over.pct > 50 ? "OVER" : "UNDER";
    // BetsAPI's over/under odds are for its own line, so they only go with a pick at that exact line.
    const atBookLine = match.odds.totalLine !== null && line === match.odds.totalLine;
    const pickOdds = !atBookLine ? null : pick === "OVER" ? match.odds.overOdds : pick === "UNDER" ? match.odds.underOdds : null;
    const e = edge(asBot ? all : h2h, pickLine);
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
              playType: asBot ? "BOT" : "PERSONAL",
              selection: pick,
              pointsLine: pick ? pickLine : null,
              ouStats: s.over.of ? `${s.over.n}/${s.over.of - s.over.n}` : null,
              ouHitRate: s.over.pct,
              edge: e && e.side === pick ? e.edge : null,
              stakeUnits: units,
              lineLimit: asBot ? bot.limit : null,
              odds: pickOdds ?? (settings.useAverageOdds ? settings.averageOdds : null),
            },
          ],
        },
      });
    setState({ busy: true });
    try {
      let r = (await send(false)).results[0];
      if (r.status === "similar" && window.confirm(`${r.message}\n\nAdd it anyway?`)) r = (await send(true)).results[0];
      if (r.status === "created")
        setState({
          busy: false,
          done: `Alarm set ${settings.defaultReminderMinutes} min before${asBot ? ` · Bot play ${units}U ${bot.pick} ${pickLine}, ${limitText(bot.pick, bot.limit)}` : pick ? ` · ${pick} ${line}` : ""}`,
        });
      else setState({ busy: false, error: r.message ?? "Couldn't add it." });
    } catch (err) {
      setState({ busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
  return (
    <div className="mt-3">
      <button type="button" className="btn w-full bg-amber-400 py-2.5 font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-60" disabled={state.busy || Boolean(state.done)} onClick={() => void add()}>
        {state.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : state.done ? <Check className="h-4 w-4" /> : <BellPlus className="h-4 w-4" />}
        {state.done ? "Added to your dashboard" : asBot ? `Add alarm · Bot play ${units}U ${bot.pick} ${pickLine}` : "Add alarm"}
      </button>
      {state.done && <p className="mt-1 text-center text-[11px] text-over">{state.done}</p>}
      {state.error && <p className="mt-1 text-center text-[11px] text-under">{state.error}</p>}
      {!state.done && !state.error && (
        <p className="mt-1 text-center text-[11px] text-muted">
          {asBot
            ? holds
              ? `Adds it as a bot play: ${units}U ${bot.pick} ${pickLine}, still one ${limitText(bot.pick, bot.limit)}.`
              : `${line} is past ${bot.limit}, so it's added at ${bot.line} as a bot play, still one ${limitText(bot.pick, bot.limit)}: at the alarm, bet only if the line is ${bot.limit} or ${bot.pick === "OVER" ? "lower" : "higher"}.`
              : "Uses the O/U at the line and period below as the pick (a personal play)."}
        </p>
      )}
    </div>
  );
}

/** "2-1" (won-lost) against anyone in the hours before the match. */
function TodayForm({ form }: { form: PlayerForm }) {
  if (!form.played) return <span>no games yet</span>;
  return (
    <span className="tabular text-text">
      {form.won}-{form.lost}
    </span>
  );
}

/** EDGE at the line on screen: the score, its bar, and each signal with its weight. */
function EdgeBreakdown({ e, line }: { e: EdgeResult; line: number }) {
  const tone = edgeTone(e.edge);
  return (
    <details className="mt-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-muted">
      <summary className="flex cursor-pointer list-none items-center gap-2">
        <span className={`font-semibold ${tone === "strong" ? "text-over" : tone === "fair" ? "text-amber-300" : "text-muted"}`}>
          EDGE {e.edge}% {e.side}
        </span>
        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
          <span className={`block h-full rounded-full ${tone === "strong" ? "bg-over" : tone === "fair" ? "bg-amber-400" : "bg-slate-500"}`} style={{ width: `${Math.max(2, e.edge)}%` }} />
        </span>
        <span className="shrink-0 text-[11px]">how it&apos;s worked out</span>
      </summary>
      <p className="mt-2">
        {e.meetings} meetings at {line}: more went {e.side === "OVER" ? "over" : "under"}, so each signal is scored toward {e.side === "OVER" ? "the over" : "the under"} as (rate − 50%) × 2 (0 when it points
        the other way), and EDGE is their weighted average.
      </p>
      <table className="mt-1.5 w-full tabular">
        <thead className="text-[11px]">
          <tr>
            <th className="py-0.5 text-left font-medium">Signal</th>
            <th className="py-0.5 text-right font-medium">Rate</th>
            <th className="py-0.5 text-right font-medium">Score</th>
            <th className="py-0.5 text-right font-medium">Weight</th>
          </tr>
        </thead>
        <tbody>
          {e.signals.map((x) => (
            <tr key={x.label} className="text-text">
              <td className="py-0.5">{x.label}</td>
              <td className="py-0.5 text-right">{x.pct}%</td>
              <td className="py-0.5 text-right">{Math.round(x.score * 100)}</td>
              <td className="py-0.5 text-right text-muted">×{x.weight}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
