"use client";

import Link from "next/link";
import { useCallback, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Bot, Swords, Trophy, User } from "lucide-react";
import type { BetRowWithMatch } from "@/lib/bets/queries";
import { formatUnits, summarize, summarizeBy, type ProfitSummary } from "@/lib/bets/profit";
import { formatDayLabel, formatTime } from "@/lib/format";
import { PlayTypeChip, ProfitAmount, ResultChip } from "./BetBits";
import { useSettings } from "./SettingsProvider";
import { useNotifications } from "./NotificationProvider";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client-api";
import { useToday } from "./useNow";
import { ProfitChart } from "./ProfitChart";
import { DailyCalendar } from "./DailyCalendar";
import { cumulativeSeries, dailyPL, dayKey } from "@/lib/bets/daily";
import { X } from "lucide-react";
import { DateTime } from "luxon";
import { SELECTIONS, SELECTION_LABEL, isMainPick, pickText, type Selection } from "@/lib/selection";
import { PICK_SERIES, PickCompareChart } from "./PickCompareChart";
import { AddPastBet } from "./AddPastBet";
import { MATCHUP_BUCKETS, MATCHUP_LABEL, matchupBucket, type MatchupBucket } from "@/lib/bets/matchups";
import { tidyCompetition } from "@/lib/leagues";
import { SummaryStats, pct } from "./SummaryStats";
import { Segmented } from "./Segmented";
import { unitSizeAt } from "@/lib/bets/unit-size";
import { PlayerProfit, type PlayerKind } from "./PlayerProfit";
import { rowIsFor } from "@/lib/bets/by-player";

type Period = "7d" | "30d" | "90d" | "all";
type TypeFilter = "ALL" | "BOT" | "PERSONAL" | "REFLEX";
/** Which section a bet is in: Reflex Pong plays are their own, never Bot or Personal. */
const section = (r: BetRowWithMatch): Exclude<TypeFilter, "ALL"> => (r.reflexPong ? "REFLEX" : r.playType);
type PickFilter = "ALL" | Selection;
type SortKey = "date" | "profit" | "stake" | "odds";

const PERIODS: { id: Period; label: string; days: number | null }[] = [
  { id: "7d", label: "7D", days: 7 },
  { id: "30d", label: "30D", days: 30 },
  { id: "90d", label: "90D", days: 90 },
  { id: "all", label: "All", days: null },
];

/**
 * `title` changes the heading (e.g. "Sam's profit" when tailing); `readOnly`
 * is for someone else's bets: no links to match pages you can't open.
 */
export function ProfitPage({ initial: fromServer, title = "Profit", readOnly = false }: { initial: BetRowWithMatch[]; title?: string; readOnly?: boolean }) {
  const { settings } = useSettings();
  const { notify } = useNotifications();
  const router = useRouter();
  // Local copy so a Bot / Personal change shows at once; replaced when the server sends fresh rows.
  const [initial, setRows] = useState(fromServer);
  const [seen, setSeen] = useState(fromServer);
  if (seen !== fromServer) {
    setSeen(fromServer);
    setRows(fromServer);
  }
  const [switching, setSwitching] = useState<string | null>(null);
  /** Bot <-> Personal for one row: the whole match, or just that pick of a split bet. */
  const switchPlayType = async (row: BetRowWithMatch) => {
    const next = row.playType === "BOT" ? "PERSONAL" : "BOT";
    const before = initial;
    setRows((rows) => rows.map((r) => (r.id === row.id ? { ...r, playType: next } : r)));
    setSwitching(row.id);
    try {
      if (row.split) {
        await api(`/api/matches/${row.matchId}/bet`, { method: "PUT", json: { leg: { index: row.split.index, playType: next } } });
      } else {
        await api(`/api/matches/${row.matchId}`, { method: "PATCH", json: { playType: next } });
      }
      router.refresh();
    } catch (err) {
      setRows(before);
      notify("Couldn't change the play type", err instanceof Error ? err.message : String(err));
    } finally {
      setSwitching(null);
    }
  };
  const tz = settings.timezone;
  const [period, setPeriod] = useState<{ id: Period; fromDay: string | null }>({ id: "all", fromDay: null });
  const [type, setType] = useState<TypeFilter>("ALL");
  const [pick, setPick] = useState<PickFilter>("ALL");
  const [mu, setMu] = useState<"ALL" | MatchupBucket>("ALL");
  const [chartMode, setChartMode] = useState<"total" | "picks">("total");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "date", desc: true });
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  // A player or pair picked in the Players table: the Bets table shows their bets.
  const [who, setWho] = useState<{ kind: PlayerKind; key: string; label: string } | null>(null);
  const betsRef = useRef<HTMLElement>(null);
  const today = useToday(tz);

  // Each bet with what a unit was worth on its match's day, so money totals add up what the bets really paid.
  const sized = useMemo(() => initial.map((r) => ({ ...r, unitSize: unitSizeAt(settings, r.startsAt) })), [initial, settings]);
  const inPeriod = useMemo(
    () => (period.fromDay === null ? sized : sized.filter((r) => dayKey(r.startsAt, tz) >= period.fromDay!)),
    [sized, period.fromDay, tz],
  );
  const playOk = useCallback((r: BetRowWithMatch) => type === "ALL" || section(r) === type, [type]);
  // Previous matchups of the players (from the O/U record).
  const muOk = useCallback((r: BetRowWithMatch) => mu === "ALL" || matchupBucket(r.matchups) === mu, [mu]);
  const typeOk = useCallback((r: BetRowWithMatch) => playOk(r) && muOk(r), [playOk, muOk]);
  const pickOk = useCallback((r: BetRowWithMatch) => pick === "ALL" || r.selection === pick, [pick]);
  const bot = useMemo(() => summarize(inPeriod.filter((r) => section(r) === "BOT" && pickOk(r) && muOk(r))), [inPeriod, pickOk, muOk]);
  const personal = useMemo(() => summarize(inPeriod.filter((r) => section(r) === "PERSONAL" && pickOk(r) && muOk(r))), [inPeriod, pickOk, muOk]);
  // Reflex Pong plays (the app's own picks): a section of their own, not in Bot or Personal.
  const reflexRows = useMemo(() => inPeriod.filter((r) => section(r) === "REFLEX" && pickOk(r) && muOk(r)), [inPeriod, pickOk, muOk]);
  const reflex = useMemo(() => summarize(reflexRows), [reflexRows]);
  // Profit by how many times the players have met before.
  const matchups = useMemo(
    () => MATCHUP_BUCKETS.map((b) => ({ b, summary: summarize(inPeriod.filter((r) => playOk(r) && pickOk(r) && matchupBucket(r.matchups) === b)) })),
    [inPeriod, playOk, pickOk],
  );
  const noMatchupData = useMemo(() => inPeriod.filter((r) => playOk(r) && pickOk(r) && r.matchups === null).length, [inPeriod, playOk, pickOk]);
  // Over / Under / Sweep performance for the chosen play type.
  const picks = useMemo(
    () => SELECTIONS.map((sel) => ({ sel, summary: summarize(inPeriod.filter((r) => typeOk(r) && r.selection === sel)) })),
    [inPeriod, typeOk],
  );
  const filtered = useMemo(() => inPeriod.filter((r) => typeOk(r) && pickOk(r)), [inPeriod, typeOk, pickOk]);
  const overall = useMemo(() => summarize(filtered), [filtered]);
  const byCompetition = useMemo(() => summarizeBy(filtered, (r) => tidyCompetition(r.competition) ?? "Unknown competition"), [filtered]);

  // Daily P/L for the chosen play type (the calendar can page through any month).
  const daily = useMemo(() => dailyPL(sized.filter((r) => typeOk(r) && pickOk(r)), tz), [sized, typeOk, pickOk, tz]);
  const series = useMemo(() => {
    const keys = [...daily.keys()].sort();
    const to = today ?? keys[keys.length - 1];
    const from = period.fromDay ?? keys[0];
    return from && to ? cumulativeSeries(daily, from, to < from ? from : to) : [];
  }, [daily, today, period.fromDay]);
  // One running total per pick, over the same days.
  const pickSeries = useMemo(() => {
    const perPick = SELECTIONS.map((sel) => ({ sel, days: dailyPL(sized.filter((r) => typeOk(r) && r.selection === sel), tz) }));
    const keys = perPick.flatMap((p) => [...p.days.keys()]).sort();
    const to = today ?? keys[keys.length - 1];
    const from = period.fromDay ?? keys[0];
    if (!from || !to) return [];
    return perPick.map((p) => ({ pick: p.sel, points: cumulativeSeries(p.days, from, to < from ? from : to) }));
  }, [sized, typeOk, today, period.fromDay, tz]);
  const scope = [
    type === "ALL" ? "all plays" : type === "BOT" ? "bot plays" : type === "REFLEX" ? "Reflex Pong plays" : "personal plays",
    pick === "ALL" ? null : `${SELECTION_LABEL[pick]} picks`,
    mu === "ALL" ? null : `${MATCHUP_LABEL[mu]} matchups`,
  ]
    .filter(Boolean)
    .join(" · ");

  // The bets of the day picked on the calendar (same filters as the calendar).
  const dayRows = useMemo(
    () => (selectedDay ? sized.filter((r) => typeOk(r) && pickOk(r) && dayKey(r.startsAt, tz) === selectedDay) : null),
    [sized, typeOk, pickOk, selectedDay, tz],
  );

  const sorted = useMemo(() => {
    const val = (r: BetRowWithMatch): number => {
      switch (sort.key) {
        case "profit":
          return r.profit ?? (sort.desc ? -Infinity : Infinity);
        case "stake":
          return r.stake;
        case "odds":
          return r.odds ?? (sort.desc ? -Infinity : Infinity);
        default:
          return new Date(r.startsAt).getTime();
      }
    };
    // A day picked on the calendar shows that day's bets, whatever the period.
    const rows = (dayRows ?? filtered).filter((r) => !who || rowIsFor(r, who.kind, who.key));
    return [...rows].sort((a, b) => (sort.desc ? val(b) - val(a) : val(a) - val(b)));
  }, [filtered, dayRows, sort, who]);

  // The most profitable pick (only once at least two picks have settled bets).
  const settledPicks = picks.filter((p) => p.summary.settled > 0).sort((a, b) => b.summary.profit - a.summary.profit);
  const pickLeader =
    settledPicks.length >= 2 && settledPicks[0].summary.profit !== settledPicks[1].summary.profit ? settledPicks[0].sel : null;
  const settledMu = matchups.filter((m) => m.summary.settled > 0).sort((a, c) => c.summary.profit - a.summary.profit);
  const matchupLeader = settledMu.length >= 2 && settledMu[0].summary.profit !== settledMu[1].summary.profit ? settledMu[0].b : null;
  const leader = bot.settled && personal.settled ? (bot.profit === personal.profit ? null : bot.profit > personal.profit ? "BOT" : "PERSONAL") : null;
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: true }));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {readOnly ? <h2 className="text-lg font-semibold tracking-tight">{title}</h2> : <h1 className="text-xl font-semibold tracking-tight">{title}</h1>}
          <p className="text-sm text-muted">
            In units · {readOnly ? "money amounts use your unit size, " : ""}1u = {settings.currency}
            {settings.unitSize}
            {settings.unitSizeHistory.length ? ` now (${settings.currency}${settings.unitSizeHistory[settings.unitSizeHistory.length - 1].unitSize} before ${DateTime.fromISO(settings.unitSizeHistory[settings.unitSizeHistory.length - 1].until).setZone(tz).toFormat("d LLL")})` : ""}
            {" "}(change in{" "}
            <Link href="/settings#units" className="underline hover:text-text">
              Settings
            </Link>
            )
          </p>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap gap-2">
          <Segmented
            label="Period"
            value={period.id}
            options={PERIODS.map((p) => ({ id: p.id, label: p.label }))}
            onChange={(id) => {
              const p = PERIODS.find((x) => x.id === id)!;
              // "7D" = today and the 6 days before it (calendar days in the user's timezone).
              const fromDay = p.days ? DateTime.now().setZone(tz).minus({ days: p.days - 1 }).toISODate() : null;
              setPeriod({ id: p.id, fromDay });
            }}
          />
          <Segmented
            label="Play type"
            value={type}
            options={[
              { id: "ALL", label: "All" },
              { id: "BOT", label: "Bot" },
              { id: "PERSONAL", label: "Personal" },
              { id: "REFLEX", label: "Reflex Pong" },
            ]}
            onChange={(id) => setType(id as TypeFilter)}
          />
          <Segmented
            label="Pick"
            value={pick}
            options={[{ id: "ALL", label: "All picks" }, ...SELECTIONS.map((sel) => ({ id: sel, label: SELECTION_LABEL[sel] }))]}
            onChange={(id) => setPick(id as PickFilter)}
          />
          <Segmented
            label="Matchups"
            value={mu}
            options={[{ id: "ALL", label: "All matchups" }, ...MATCHUP_BUCKETS.map((b) => ({ id: b, label: MATCHUP_LABEL[b] }))]}
            onChange={(id) => setMu(id as "ALL" | MatchupBucket)}
          />
        </div>
      </div>

      {!readOnly && (
        <div className="flex justify-end">
          <AddPastBet />
        </div>
      )}

      <section className="card grid grid-cols-2 gap-4 p-4 sm:grid-cols-5">
        <div className="col-span-2">
          <p className="label">Profit · {scope}</p>
          <ProfitAmount units={overall.profit} money={overall.profitMoney} size="lg" />
        </div>
        <Stat label="ROI" value={pct(overall.roi)} tone={overall.roi === null ? undefined : overall.roi >= 0 ? "text-over" : "text-under"} />
        <Stat label="Win rate" value={overall.winRate === null ? "–" : `${overall.winRate}%`} sub={`${overall.won}W - ${overall.lost}L${overall.void ? ` - ${overall.void}V` : ""}`} />
        <Stat label="Staked" value={formatUnits(overall.staked, false)} sub={`${overall.bets} bets · ${overall.pending} pending`} />
      </section>

      {overall.missingOdds > 0 && (
        <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
          {overall.missingOdds} won bet(s) have no odds yet, so their profit is not counted. Add the odds on the match.
        </p>
      )}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <PlayTypeCard title="Bot plays" icon={<Bot className="h-4 w-4" />} summary={bot} leading={leader === "BOT"} active={type === "BOT"} onSelect={() => setType(type === "BOT" ? "ALL" : "BOT")} />
        <PlayTypeCard
          title="Personal plays"
          icon={<User className="h-4 w-4" />}
          summary={personal}
          leading={leader === "PERSONAL"}
          active={type === "PERSONAL"}
          onSelect={() => setType(type === "PERSONAL" ? "ALL" : "PERSONAL")}
        />
        <ReflexPongCard rows={reflexRows} summary={reflex} active={type === "REFLEX"} onSelect={() => setType(type === "REFLEX" ? "ALL" : "REFLEX")} />
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold">
          Picks <span className="font-normal text-muted">· how each pick is doing{type === "ALL" ? "" : ` (${type === "BOT" ? "bot" : type === "REFLEX" ? "Reflex Pong" : "personal"} plays)`}</span>
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {picks.filter(({ sel, summary }) => summary.bets > 0 || isMainPick(sel) || pick === sel).map(({ sel, summary }) => (
            <PlayTypeCard
              key={sel}
              title={SELECTION_LABEL[sel]}
              icon={
                <svg width="16" height="8" aria-hidden="true">
                  <line x1="1" x2="15" y1="4" y2="4" stroke={PICK_SERIES[sel].color} strokeWidth="3" strokeDasharray={PICK_SERIES[sel].dash} strokeLinecap="round" />
                </svg>
              }
              summary={summary}
              leading={pickLeader === sel}
              active={pick === sel}
              onSelect={() => setPick(pick === sel ? "ALL" : sel)}
            />
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold">
          Matchups{" "}
          <span className="font-normal text-muted">
            · profit by how often the players have met before (O/U record, e.g. 11/3 = 14)
            {noMatchupData ? ` · ${noMatchupData} bet${noMatchupData === 1 ? "" : "s"} without O/U stats not counted` : ""}
          </span>
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {matchups.map(({ b, summary }) => (
            <PlayTypeCard
              key={b}
              title={`${MATCHUP_LABEL[b]} matchups`}
              icon={<Swords className="h-4 w-4" />}
              summary={summary}
              leading={matchupLeader === b}
              active={mu === b}
              onSelect={() => setMu(mu === b ? "ALL" : b)}
            />
          ))}
        </div>
      </section>

      <section className="grid gap-3 lg:grid-cols-2">
        <div className="card min-w-0 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              Running profit
              <span className="font-normal text-muted"> · {chartMode === "picks" ? `by pick${type === "ALL" ? "" : ` · ${type === "BOT" ? "bot" : type === "REFLEX" ? "Reflex Pong" : "personal"} plays`}` : scope}</span>
            </h2>
            <span className="flex items-center gap-2">
              <span className="text-xs text-muted">{period.fromDay ? `last ${PERIODS.find((x) => x.id === period.id)!.days} days` : "all time"}</span>
              <Segmented
                label="Chart"
                value={chartMode}
                options={[
                  { id: "total", label: "Total" },
                  { id: "picks", label: "By pick" },
                ]}
                onChange={(id) => setChartMode(id as "total" | "picks")}
              />
            </span>
          </div>
          {chartMode === "picks" ? (
            <PickCompareChart series={pickSeries} unitSize={settings.unitSize} currency={settings.currency} />
          ) : (
            <ProfitChart points={series} unitSize={settings.unitSize} currency={settings.currency} />
          )}
        </div>
        <div className="card min-w-0 p-3">
          <h2 className="mb-2 text-sm font-semibold">
            Daily P/L
            <span className="font-normal text-muted"> · {scope}</span>
          </h2>
          <DailyCalendar days={daily} today={today} selected={selectedDay} onSelect={setSelectedDay} unitSize={settings.unitSize} currency={settings.currency} />
          {selectedDay && dayRows && <DayStats day={selectedDay} rows={dayRows} onClose={() => setSelectedDay(null)} />}
        </div>
      </section>

      <PlayerProfit
        rows={filtered}
        scope={scope}
        selected={who}
        onSelect={(next) => {
          setWho(next);
          if (next) betsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      />

      {byCompetition.length > 1 && (
        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-3 py-2 text-sm font-semibold">By competition</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-1.5 font-medium">Competition</th>
                  <th className="px-3 py-1.5 text-right font-medium">Bets</th>
                  <th className="px-3 py-1.5 text-right font-medium">Win rate</th>
                  <th className="px-3 py-1.5 text-right font-medium">ROI</th>
                  <th className="px-3 py-1.5 text-right font-medium">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {byCompetition.map(({ key, summary }) => (
                  <tr key={key}>
                    <td className="max-w-[16rem] truncate px-3 py-1.5">{key}</td>
                    <td className="px-3 py-1.5 text-right tabular">{summary.bets}</td>
                    <td className="px-3 py-1.5 text-right tabular">{summary.winRate === null ? "–" : `${summary.winRate}%`}</td>
                    <td className="px-3 py-1.5 text-right tabular">{pct(summary.roi)}</td>
                    <td className="px-3 py-1.5 text-right">
                      <ProfitAmount units={summary.profit} money={summary.profitMoney} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section ref={betsRef} className="card scroll-mt-4 overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-3 py-2">
          <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            Bets
            {selectedDay && (
              <button className="chip gap-1 bg-accent/15 text-accent" onClick={() => setSelectedDay(null)} aria-label="Show all days">
                {DateTime.fromISO(selectedDay).toFormat("ccc d LLL")} <X className="h-3 w-3" />
              </button>
            )}
            {who && (
              <button className="chip max-w-[16rem] gap-1 bg-accent/15 text-accent" onClick={() => setWho(null)} aria-label="Show every player's bets">
                <span className="truncate">{who.label}</span> <X className="h-3 w-3 shrink-0" />
              </button>
            )}
          </h2>
          <span className="text-xs text-muted">{sorted.length} shown</span>
        </div>
        {sorted.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted">
            No bets yet. Click &ldquo;I&apos;ve placed the bet&rdquo; on an alarm, or &ldquo;Record bet&rdquo; on a match card, then mark it Won / Lost.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <SortHeader label="Date" k="date" sort={sort} onSort={sortBy} />
                  <th className="px-3 py-1.5 font-medium">Match</th>
                  <th className="px-3 py-1.5 font-medium">Type</th>
                  <SortHeader label="Stake" k="stake" sort={sort} onSort={sortBy} right />
                  <SortHeader label="Odds" k="odds" sort={sort} onSort={sortBy} right />
                  <th className="px-3 py-1.5 font-medium">Result</th>
                  <SortHeader label="Profit" k="profit" sort={sort} onSort={sortBy} right />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sorted.map((r) => (
                  <tr key={r.id} className="hover:bg-panel-2/60">
                    <td className="whitespace-nowrap px-3 py-1.5 text-xs text-muted">
                      {formatDayLabel(r.startsAt, tz)} {formatTime(r.startsAt, tz)}
                    </td>
                    <td className="max-w-[18rem] px-3 py-1.5">
                      {readOnly ? (
                        <span className="block truncate">
                          {r.player1} <span className="text-muted">vs</span> {r.player2}
                        </span>
                      ) : (
                        <Link href={`/matches/${r.matchId}`} className="block truncate hover:underline">
                          {r.player1} <span className="text-muted">vs</span> {r.player2}
                        </Link>
                      )}
                      <span className="block truncate text-[11px] text-muted">
                        {r.selection ? `${pickText(r.selection, r.pointsLine)} · ` : ""}
                        {r.split ? `split ${r.split.index + 1}/${r.split.of} · ` : ""}
                        {r.matchups !== null ? `${r.matchups} matchups · ` : ""}
                        {r.competition ?? "Unknown competition"}
                      </span>
                    </td>
                    <td className="px-3 py-1.5">
                      {r.reflexPong ? (
                        <PlayTypeChip playType={r.playType} reflexPong />
                      ) : readOnly ? (
                        <PlayTypeChip playType={r.playType} />
                      ) : (
                        <button
                          className="rounded-full transition-opacity hover:opacity-80 disabled:opacity-50"
                          disabled={switching === r.id}
                          onClick={() => void switchPlayType(r)}
                          title={`Click to make this a ${r.playType === "BOT" ? "personal" : "bot"} play`}
                          aria-label={`${r.playType === "BOT" ? "Bot" : "Personal"} play - change to ${r.playType === "BOT" ? "personal" : "bot"}`}
                        >
                          <PlayTypeChip playType={r.playType} />
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular">{formatUnits(r.stake, false)}</td>
                    <td className="px-3 py-1.5 text-right tabular">{r.odds ? r.odds.toFixed(2) : "–"}</td>
                    <td className="px-3 py-1.5">
                      <ResultChip result={r.result} />
                    </td>
                    <td className="px-3 py-1.5 text-right">{r.profit !== null ? <ProfitAmount units={r.profit} at={r.startsAt} /> : <span className="text-muted">–</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div>
      <p className="label">{label}</p>
      <p className={`tabular text-lg font-semibold ${tone ?? ""}`}>{value}</p>
      {sub && <p className="text-[11px] text-muted">{sub}</p>}
    </div>
  );
}

/**
 * Reflex Pong tracker: profit, ROI and win rate of the plays labelled Reflex
 * Pong (the app's own picks), the running total bet by bet and the last 10
 * results. A section of their own: not counted in Bot or Personal.
 */
function ReflexPongCard({ rows, summary, active, onSelect }: { rows: BetRowWithMatch[]; summary: ProfitSummary; active: boolean; onSelect: () => void }) {
  const settled = [...rows].filter((r) => r.result !== "PENDING" && r.profit !== null).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const points: number[] = [0];
  for (const r of settled) points.push(Math.round((points[points.length - 1] + r.profit!) * 100) / 100);
  const run = points[points.length - 1];
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const span = hi - lo || 1;
  const x = (i: number) => (points.length > 1 ? (i / (points.length - 1)) * 100 : 0);
  const y = (v: number) => 28 - ((v - lo) / span) * 26;
  const up = run >= 0;
  const last = settled.slice(-10).reverse();
  return (
    <button
      onClick={onSelect}
      aria-pressed={active}
      className={`card flex h-full flex-col border-amber-400/40 bg-amber-400/[.05] p-3 text-left transition-colors hover:border-amber-400/70 ${active ? "ring-2 ring-amber-400" : ""}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-amber-200">
          <Swords className="h-4 w-4" /> Reflex Pong
        </h2>
        <span className="chip bg-amber-400/20 text-[10px] font-semibold text-amber-200">TRACKER</span>
      </div>
      <div className="mt-2">
        <ProfitAmount units={summary.profit} money={summary.profitMoney} size="lg" />
      </div>
      <SummaryStats summary={summary} />
      {settled.length >= 2 ? (
        <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="mt-2 h-10 w-full" role="img" aria-label={`Running profit over ${settled.length} settled Reflex Pong plays`}>
          {lo < 0 && hi > 0 && <line x1="0" x2="100" y1={y(0)} y2={y(0)} className="stroke-line" strokeWidth="0.6" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />}
          <polyline points={points.map((v, i) => `${x(i)},${y(v)}`).join(" ")} fill="none" className={up ? "stroke-over" : "stroke-under"} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </svg>
      ) : null}
      {last.length > 0 && (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-muted">
          Last {last.length}:
          {last.map((r) => (
            <span
              key={r.id}
              title={`${r.player1} vs ${r.player2}: ${r.result.toLowerCase()}`}
              className={`inline-block h-2.5 w-2.5 rounded-full ${r.result === "WON" ? "bg-over" : r.result === "LOST" ? "bg-under" : "bg-line"}`}
            />
          ))}
        </p>
      )}
      <p className="mt-1 text-[11px] text-muted">
        {summary.bets
          ? `${summary.bets} bets · ${summary.pending} pending${summary.avgOdds ? ` · avg odds ${summary.avgOdds.toFixed(2)}` : ""}`
          : "None yet: add a bot play from Matchups, or tick Reflex Pong on any match."}
      </p>
    </button>
  );
}

function PlayTypeCard({
  title,
  icon,
  summary,
  leading,
  active,
  onSelect,
}: {
  title: string;
  icon: React.ReactNode;
  summary: ProfitSummary;
  leading: boolean;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button onClick={onSelect} aria-pressed={active} className={`card flex h-full flex-col p-3 text-left transition-colors hover:border-muted/40 ${active ? "ring-2 ring-accent" : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          {icon} {title}
        </h2>
        {leading && (
          <span className="chip gap-1 bg-over/15 text-over">
            <Trophy className="h-3 w-3" /> More profitable
          </span>
        )}
      </div>
      <div className="mt-2">
        <ProfitAmount units={summary.profit} money={summary.profitMoney} size="lg" />
      </div>
      <SummaryStats summary={summary} />
      <p className="mt-1 text-[11px] text-muted">
        {summary.bets} bets · {summary.pending} pending{summary.avgOdds ? ` · avg odds ${summary.avgOdds.toFixed(2)}` : ""}
      </p>
    </button>
  );
}

function SortHeader({ label, k, sort, onSort, right }: { label: string; k: SortKey; sort: { key: SortKey; desc: boolean }; onSort: (k: SortKey) => void; right?: boolean }) {
  const active = sort.key === k;
  return (
    <th className={`px-3 py-1.5 font-medium ${right ? "text-right" : ""}`} aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button className={`inline-flex items-center gap-0.5 uppercase ${active ? "text-text" : "hover:text-text"}`} onClick={() => onSort(k)}>
        {label}
        {active && (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </th>
  );
}

/** Stats of the day picked on the calendar: totals, Bot vs Personal and each pick. */
function DayStats({ day, rows, onClose }: { day: string; rows: BetRowWithMatch[]; onClose: () => void }) {
  const all = summarize(rows);
  const byType = (["BOT", "PERSONAL", "REFLEX"] as const)
    .map((t) => ({ label: t === "BOT" ? "Bot plays" : t === "PERSONAL" ? "Personal plays" : "Reflex Pong plays", summary: summarize(rows.filter((r) => section(r) === t)) }))
    .filter((g) => g.summary.bets > 0);
  const byPick = SELECTIONS.map((sel) => ({ label: SELECTION_LABEL[sel], summary: summarize(rows.filter((r) => r.selection === sel)) })).filter(
    (g) => g.summary.bets > 0,
  );
  const line = (label: string, s: ProfitSummary) => (
    <tr key={label}>
      <td className="py-1 pr-2">{label}</td>
      <td className="py-1 pr-2 text-right tabular text-muted">
        {s.won}-{s.lost}
        {s.void ? `-${s.void}` : ""}
        {s.pending ? ` · ${s.pending} pending` : ""}
      </td>
      <td className="py-1 pr-2 text-right tabular text-muted">{pct(s.roi)}</td>
      <td className="py-1 text-right">
        <ProfitAmount units={s.profit} money={s.profitMoney} />
      </td>
    </tr>
  );
  return (
    <section className="mt-3 rounded-lg border border-line p-3" aria-label={`Stats for ${DateTime.fromISO(day).toFormat("cccc d LLLL")}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{DateTime.fromISO(day).toFormat("cccc d LLLL")}</h3>
        <button className="rounded-md p-1 text-muted hover:text-text" onClick={onClose} aria-label="Close day stats">
          <X className="h-4 w-4" />
        </button>
      </div>
      {all.bets === 0 ? (
        <p className="mt-1 text-xs text-muted">No bets on this day.</p>
      ) : (
        <>
          <div className="mt-1">
            <ProfitAmount units={all.profit} money={all.profitMoney} size="lg" />
          </div>
          <dl className="mt-2 grid grid-cols-3 gap-2 text-xs sm:grid-cols-6">
            <div>
              <dt className="text-muted">Bets</dt>
              <dd className="tabular font-semibold">
                {all.bets}
                {all.pending ? <span className="block text-[11px] font-normal text-muted">{all.pending} pending</span> : null}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Record</dt>
              <dd className="tabular font-semibold">
                {all.won}-{all.lost}
                {all.void ? `-${all.void}` : ""}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Win rate</dt>
              <dd className="tabular font-semibold">{all.winRate === null ? "–" : `${all.winRate}%`}</dd>
            </div>
            <div>
              <dt className="text-muted">ROI</dt>
              <dd className={`tabular font-semibold ${all.roi === null ? "" : all.roi >= 0 ? "text-over" : "text-under"}`}>{pct(all.roi)}</dd>
            </div>
            <div>
              <dt className="text-muted">Staked</dt>
              <dd className="tabular font-semibold">{formatUnits(all.staked, false)}</dd>
            </div>
            <div>
              <dt className="text-muted">Avg odds</dt>
              <dd className="tabular font-semibold">{all.avgOdds === null ? "–" : all.avgOdds.toFixed(2)}</dd>
            </div>
          </dl>
          <table className="mt-3 w-full text-xs">
            <thead className="text-left text-[10px] uppercase tracking-wide text-muted">
              <tr>
                <th className="pb-1 font-medium" />
                <th className="pb-1 pr-2 text-right font-medium">Record</th>
                <th className="pb-1 pr-2 text-right font-medium">ROI</th>
                <th className="pb-1 text-right font-medium">Profit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {byType.map((g) => line(g.label, g.summary))}
              {byPick.map((g) => line(g.label, g.summary))}
            </tbody>
          </table>
          {all.missingOdds > 0 && <p className="mt-2 text-[11px] text-warn">{all.missingOdds} won bet(s) still need odds to count their profit.</p>}
        </>
      )}
    </section>
  );
}
