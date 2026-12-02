"use client";
import { ReflexPongToggle } from "./BetBits";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Calculator, Check, Loader2, Plus, ScanText, X } from "lucide-react";
import { SlipScanner } from "./SlipScanner";
import { BetCalculator } from "./BetCalculator";
import { combineSlipParts, combineStakes } from "@/lib/bets/slip-combine";
import { DateTime } from "luxon";
import { api } from "@/lib/client-api";
import { fromLocalInputValue } from "@/lib/format";
import { BOT_IS_OVER_UNDER, SELECTIONS, canBeBot, selectionName, type Selection } from "@/lib/selection";
import { restake, round2 } from "@/lib/bets/profit";
import { useSettings } from "./SettingsProvider";
import { useNotifications } from "./NotificationProvider";
import { DateTimeInput } from "./DateTimeInput";
import { LeagueSelect } from "./LeagueSelect";
import { PlayerSearch } from "./PlayerSearch";
import { leagueIndexOf, type PastSuggestions } from "@/lib/bets/past-games";
import { guessCompetition } from "@/lib/bets/league-index";
import { unitSizeAt } from "@/lib/bets/unit-size";

type Result = "WON" | "LOST" | "VOID" | "PENDING";

/** One account's bet in "the same bet on several accounts": its stake (money), odds and its own result. */
interface AccountBet {
  money: string;
  odds: string;
  result: Result;
}

const ACCOUNT_RESULTS: [Result, string][] = [
  ["WON", "Hit"],
  ["LOST", "Lost"],
  ["VOID", "Void"],
];

/** The match hasn't started yet (checked when saving). */
const inFuture = (iso: string) => Date.parse(iso) > Date.now();

/**
 * Profit page: record bets on matches that were already played (no alarm),
 * typed in by hand or read from bookmaker bet-slip screenshots.
 */
export function AddPastBet() {
  const [open, setOpen] = useState<null | "form" | "slips" | "calc">(null);
  if (open === "form") return <PastBetForm onClose={() => setOpen(null)} />;
  if (open === "slips") return <SlipScanner onClose={() => setOpen(null)} />;
  if (open === "calc") return <BetCalculator onClose={() => setOpen(null)} />;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <button className="btn-ghost" onClick={() => setOpen("calc")}>
        <Calculator className="h-4 w-4" /> Bet calculator
      </button>
      <button className="btn-ghost" onClick={() => setOpen("slips")}>
        <ScanText className="h-4 w-4" /> Scan bet slips
      </button>
      <button className="btn-ghost" onClick={() => setOpen("form")}>
        <Plus className="h-4 w-4" /> Add past bet
      </button>
    </div>
  );
}

function PastBetForm({ onClose }: { onClose: () => void }) {
  const { settings } = useSettings();
  const { notify } = useNotifications();
  const router = useRouter();
  const tz = settings.timezone;
  const [nowLocal] = useState(() => DateTime.now().setZone(tz).toFormat("yyyy-MM-dd'T'HH:mm"));
  const [f, setF] = useState({
    player1: "",
    player2: "",
    competition: "",
    startsAt: nowLocal,
    playType: "BOT" as "BOT" | "PERSONAL",
    reflexPong: false,
    selection: "" as "" | Selection,
    pointsLine: "",
    stake: "1",
    odds: "",
    result: "WON" as Result,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof f>) => setF((prev) => ({ ...prev, ...patch }));

  // Player names to pick from as you type (loaded once; the search runs here).
  const [suggestions, setSuggestions] = useState<PastSuggestions | null>(null);
  useEffect(() => {
    let live = true;
    api<PastSuggestions>("/api/bets/past/suggestions")
      .then((s) => live && setSuggestions(s))
      .catch(() => {}); // Without them the form works as before.
    return () => {
      live = false;
    };
  }, []);
  const leagues = useMemo(() => (suggestions ? leagueIndexOf(suggestions.players) : null), [suggestions]);
  // Where the league came from; null = chosen by you (then it's left alone).
  const [leagueFrom, setLeagueFrom] = useState<"auto" | "guess" | null>("auto");

  /** New player names: the league follows the players' past matches unless you chose one. */
  const setPlayers = (patch: { player1?: string; player2?: string }) => {
    const next = { ...f, ...patch };
    if (leagueFrom === null || !leagues) return set(patch);
    const guess = guessCompetition(next.player1, next.player2, leagues);
    if (guess) {
      set({ ...patch, competition: guess });
      setLeagueFrom("guess");
    } else {
      // Nothing known about these players: an earlier guess no longer applies.
      set({ ...patch, ...(leagueFrom !== "auto" ? { competition: "" } : {}) });
      setLeagueFrom("auto");
    }
  };

  // The stake in units or in money: whichever you typed last; the other follows (at what a unit was worth on the match's day).
  const [money, setMoney] = useState<string | null>(null);
  const unitSize = unitSizeAt(settings, fromLocalInputValue(f.startsAt, tz));
  const moneyNum = money === null ? null : Number(money.replace(/[^\d.]/g, ""));
  const unitsFromMoney = moneyNum && moneyNum > 0 && unitSize > 0 ? Math.round((moneyNum / unitSize) * 10_000) / 10_000 : null;
  const unitsNum = Number(f.stake);
  const unitsShown = money === null ? f.stake : unitsFromMoney === null ? "" : String(unitsFromMoney);
  const moneyShown = money ?? (f.stake.trim() && Number.isFinite(unitsNum) && unitsNum > 0 ? String(round2(unitsNum * unitSize)) : "");

  // The same bet on several accounts at different odds ($100 @ 1.90 + $80 @ 1.87): one stake, at the odds the
  // total pays out at ((100 x 1.90 + 80 x 1.87) / 180 = 1.8867). Null = one bet.
  const [accounts, setAccounts] = useState<AccountBet[] | null>(null);
  const amount = (v: string) => {
    const n = Number(v.replace(/[^\d.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const placed = (accounts ?? []).map((a) => ({ money: amount(a.money), odds: amount(a.odds), result: a.result })).filter((a) => a.money > 0);
  // One line hit and another lost (or was void): saved as a split bet, one pick per result, so the profit is exact.
  const mixed = new Set(placed.map((a) => a.result)).size > 1;
  const split = mixed ? combineSlipParts(placed.map((a) => ({ stake: a.money, odds: a.odds > 1 ? a.odds : null, result: a.result, pointsLine: null }))) : null;
  const combined = combineStakes(placed.map((a) => ({ stake: a.money, odds: a.odds || null })));
  const totalMoney = combined.stake;
  const combinedUnits = totalMoney > 0 && unitSize > 0 ? Math.round((totalMoney / unitSize) * 10_000) / 10_000 : null;
  const combinedOdds = mixed ? null : combined.odds;
  /** What the bets made in money (null while one is unsettled or a win has no odds). */
  const accountsProfit = placed.length && placed.every((a) => a.result !== "PENDING" && (a.result !== "WON" || a.odds > 1))
    ? Math.round(placed.reduce((sum, a) => sum + (a.result === "WON" ? a.money * (a.odds - 1) : a.result === "LOST" ? -a.money : 0), 0) * 100) / 100
    : null;
  // Split the amount over two accounts ($300 -> $150 + $150), both at the odds typed so far and both a hit.
  const startAccounts = () => {
    const total = amount(moneyShown);
    const half = Math.floor((total / 2) * 100) / 100;
    const rest = Math.round((total - half) * 100) / 100;
    const result: Result = f.result === "PENDING" ? "PENDING" : "WON";
    setAccounts([
      { money: total > 0 ? String(rest) : "", odds: f.odds, result },
      { money: total > 0 ? String(half) : "", odds: f.odds, result },
    ]);
  };
  const setAccount = (i: number, patch: Partial<AccountBet>) => setAccounts((list) => list && list.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const removeAccount = (i: number) => {
    const rest = (accounts ?? []).filter((_, j) => j !== i);
    if (rest.length > 1) return setAccounts(rest);
    // Back to one bet.
    const only = rest[0];
    setAccounts(null);
    if (only) {
      setMoney(only.money.trim() ? only.money : null);
      set({ odds: only.odds, result: only.result });
    }
  };

  const save = async () => {
    const startsAt = fromLocalInputValue(f.startsAt, tz);
    const stake = accounts ? (combinedUnits ?? NaN) : money === null ? Number(f.stake) : (unitsFromMoney ?? NaN);
    const odds = accounts ? combinedOdds : f.odds.trim() ? Number(f.odds) : null;
    if (accounts) {
      if (!placed.length) return setError("Enter how much you bet on each account.");
      if (placed.some((a) => a.odds && a.odds <= 1)) return setError("Odds must be decimal odds above 1.00 (e.g. 1.90).");
      if (placed.some((a) => a.result === "WON" && !a.odds)) return setError("Enter the odds of each bet that hit, so the win can be counted.");
      if (split && !f.selection) return setError("Choose the pick: bets that settled differently are saved as a split bet on that pick.");
      if (split?.legs && split.legs.length > 3) return setError("At most 3 different results (hit, lost, void).");
    }
    const line = f.pointsLine.trim() ? Number(f.pointsLine) : null;
    if (!f.player1.trim() || !f.player2.trim()) return setError("Enter both players.");
    if (!startsAt) return setError("Enter the date and time of the match.");
    if (inFuture(startsAt)) return setError("That's in the future - add upcoming matches with Upload or Manual so you get the alarm.");
    if (!Number.isFinite(stake) || stake <= 0) return setError(money === null && !accounts ? "Units must be a number above 0." : "Enter the amount you staked, e.g. 150.");
    // (With several accounts each line's odds were checked above; a split bet has no one set of odds.)
    if (!accounts && odds === null && f.result === "WON") return setError("Enter the odds so the profit of a win can be counted.");
    if (odds !== null && (!Number.isFinite(odds) || odds <= 1)) return setError("Odds must be decimal odds above 1.00 (e.g. 1.85).");
    if (line !== null && !Number.isFinite(line)) return setError("The line must be a number, e.g. 74.5 (or -4.5 for a spread).");
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ combined: boolean }>("/api/bets/past", {
        method: "POST",
        json: {
          player1: f.player1.trim(),
          player2: f.player2.trim(),
          competition: f.competition.trim() || null,
          startsAt,
          timezone: tz,
          playType: f.playType,
          reflexPong: f.reflexPong,
          selection: f.selection || null,
          pointsLine: line,
          // Kept to 4 decimals so an amount typed in money ($145 at $300 a unit) stays exact.
          stake: Math.round(stake * 10_000) / 10_000,
          // Typed in money: the single bets it's made of, so the same bets on a scanned slip later aren't counted twice.
          ...(accounts
            ? { parts: placed.map((a) => ({ stake: Math.round((a.money / unitSize) * 10_000) / 10_000, odds: a.odds > 1 ? a.odds : null, result: a.result })) }
            : money !== null && unitsFromMoney
              ? { parts: [{ stake: unitsFromMoney, odds, result: f.result }] }
              : {}),
          // Different results on different accounts: one pick per result (stakes in units).
          ...(split?.legs ? { legs: split.legs.map((l) => ({ stake: Math.round((l.stake / unitSize) * 10_000) / 10_000, odds: l.odds, result: l.result })) } : {}),
          odds,
          result: accounts ? (split ? split.result : (placed[0]?.result ?? f.result)) : f.result,
        },
      });
      notify(
        "Past bet added",
        res.combined
          ? `Added to your existing ${f.player1.trim()} vs ${f.player2.trim()} match.`
          : `${f.player1.trim()} vs ${f.player2.trim()} is on your Profit page.`,
      );
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const seg = <T extends string>(value: T, options: readonly (readonly [T, string])[], onChange: (v: T) => void, label: string, off?: (v: T) => string | null) => (
    <div className="flex rounded-lg border border-line p-0.5 text-xs" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          disabled={Boolean(off?.(v))}
          title={off?.(v) ?? undefined}
          className={`rounded-md px-2.5 py-1 disabled:opacity-40 ${value === v ? "bg-panel-2 font-semibold text-text" : "text-muted hover:text-text"}`}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );

  return (
    <section className="card w-full p-4" aria-label="Add a past bet">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Add a bet from a match that&apos;s already been played</h2>
        <button className="rounded-md p-1 text-muted hover:text-text" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <PlayerSearch label="Player 1" value={f.player1} suggestions={suggestions} onChange={(v) => setPlayers({ player1: v })} />
        <PlayerSearch label="Player 2" value={f.player2} suggestions={suggestions} onChange={(v) => setPlayers({ player2: v })} />
        <label>
          <span className="label">League</span>
          <LeagueSelect
            value={f.competition}
            onChange={(v) => {
              set({ competition: v });
              setLeagueFrom(null);
            }}
          />
          <span className="mt-0.5 block text-[11px] text-muted">
            {leagueFrom === "guess" ? "From the players' past matches" : "\u00a0"}
          </span>
        </label>
        <div>
          <span className="label">Date and time</span>
          <DateTimeInput value={f.startsAt} max={nowLocal} onChange={(v) => set({ startsAt: v })} />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div>
          <span className="label">Play</span>
          {seg(f.playType, [["BOT", "Bot"], ["PERSONAL", "Personal"]] as const, (v) => set({ playType: v, stake: restake(f.stake, f.playType, v) }), "Play type", (v) =>
            v === "BOT" && !canBeBot(f.selection || null) ? BOT_IS_OVER_UNDER : null,
          )}
        </div>
        <div className="pb-0.5">
          <ReflexPongToggle value={f.reflexPong} onChange={(v) => set({ reflexPong: v })} />
        </div>
        <label className="w-40">
          <span className="label">Pick</span>
          <select
            className="input py-1.5"
            value={f.selection}
            onChange={(e) => {
              const selection = e.target.value as "" | Selection;
              set({ selection, ...(canBeBot(selection || null) ? {} : { playType: "PERSONAL" as const, stake: restake(f.stake, f.playType, "PERSONAL") }) });
            }}
            aria-label="Pick"
          >
            <option value="">—</option>
            {SELECTIONS.map((s) => (
              <option key={s} value={s}>
                {selectionName(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="w-24">
          <span className="label">Line</span>
          <input className="input py-1.5 tabular" inputMode="decimal" placeholder="74.5" value={f.pointsLine} onChange={(e) => set({ pointsLine: e.target.value })} aria-label="Points line" />
        </label>
        <label className="w-20">
          <span className="label">Units</span>
          <input
            className="input py-1.5 tabular"
            inputMode="decimal"
            value={accounts ? (combinedUnits === null ? "" : String(combinedUnits)) : unitsShown}
            disabled={Boolean(accounts)}
            onChange={(e) => {
              set({ stake: e.target.value });
              setMoney(null);
            }}
            aria-label="Units"
          />
        </label>
        <label className="w-32">
          <span className="label" title="Type the amount you staked and it's turned into units">
            {settings.currency} · 1u = {settings.currency}
            {unitSize}
          </span>
          <input
            className="input py-1.5 tabular"
            inputMode="decimal"
            placeholder={String(unitSize)}
            value={accounts ? (totalMoney ? String(totalMoney) : "") : moneyShown}
            disabled={Boolean(accounts)}
            onChange={(e) => setMoney(e.target.value)}
            aria-label={`Stake in ${settings.currency}`}
          />
        </label>
        <label className="w-24">
          <span className="label">Odds</span>
          <input
            className="input py-1.5 tabular"
            inputMode="decimal"
            placeholder={accounts ? "combined" : "1.85"}
            value={accounts ? (combinedOdds === null ? "" : String(combinedOdds)) : f.odds}
            disabled={Boolean(accounts)}
            onChange={(e) => set({ odds: e.target.value })}
            aria-label="Odds"
          />
        </label>
        {!accounts && (
          <button type="button" className="pb-2 text-[11px] text-accent hover:underline" onClick={startAccounts} title="The same bet on several accounts at different odds">
            + Another account
          </button>
        )}
        <div>
          <span className="label">Result</span>
          {seg(
            // With several accounts: their result when they agree (none shown when they differ); a click sets them all.
            accounts ? (new Set(accounts.map((a) => a.result)).size > 1 ? ("" as Result) : (accounts[0]?.result ?? f.result)) : f.result,
            [["WON", "Won"], ["LOST", "Lost"], ["VOID", "Void"], ["PENDING", "Not settled"]] as const,
            (v) => {
              set({ result: v });
              if (accounts) setAccounts(accounts.map((a) => ({ ...a, result: v })));
            },
            "Result",
          )}
        </div>
      </div>
      {accounts && (
        <div className="mt-3 rounded-lg border border-line p-2" aria-label="Bets on different accounts">
          <p className="label">The same bet on different accounts · combined into one · each line hit, lost or void on its own</p>
          <div className="flex flex-col gap-1.5">
            {accounts.map((a, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="w-12 text-xs text-muted">Bet {i + 1}</span>
                <span className="text-muted">{settings.currency}</span>
                <input
                  className="input w-24 py-1 tabular"
                  inputMode="decimal"
                  placeholder="100"
                  value={a.money}
                  onChange={(e) => setAccount(i, { money: e.target.value })}
                  aria-label={`Bet ${i + 1} amount`}
                />
                <span className="text-muted">@</span>
                <input
                  className="input w-20 py-1 tabular"
                  inputMode="decimal"
                  placeholder="1.90"
                  value={a.odds}
                  onChange={(e) => setAccount(i, { odds: e.target.value })}
                  aria-label={`Bet ${i + 1} odds`}
                />
                <span className="flex rounded-lg border border-line p-0.5 text-xs" role="radiogroup" aria-label={`Bet ${i + 1} result`}>
                  {ACCOUNT_RESULTS.map(([r, text]) => (
                    <button
                      key={r}
                      type="button"
                      role="radio"
                      aria-checked={a.result === r}
                      className={`rounded-md px-2 py-0.5 ${a.result === r ? (r === "WON" ? "bg-over/15 font-semibold text-over" : r === "LOST" ? "bg-under/15 font-semibold text-under" : "bg-panel-2 font-semibold text-text") : "text-muted hover:text-text"}`}
                      onClick={() => setAccount(i, { result: r })}
                    >
                      {text}
                    </button>
                  ))}
                </span>
                <button type="button" className="rounded-md p-1 text-muted hover:text-under" onClick={() => removeAccount(i)} aria-label={`Remove bet ${i + 1}`}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {accounts.length < 10 && (
              <button type="button" className="text-accent hover:underline" onClick={() => setAccounts([...accounts, { money: "", odds: "", result: "WON" }])}>
                + Another account
              </button>
            )}
            {combinedUnits !== null && (
              <span className="text-muted">
                = {settings.currency}
                {totalMoney} → <span className="font-semibold text-text">{combinedUnits}u</span>
                {combinedOdds !== null && (
                  <>
                    {" "}
                    @ <span className="font-semibold text-text">{combinedOdds}</span> (pays {settings.currency}
                    {(combined.payout ?? 0).toFixed(2)} if it wins)
                  </>
                )}
                {split && <> · saved as a split bet ({split.legs?.length} picks, one per result)</>}
                {accountsProfit !== null && (
                  <>
                    {" "}
                    · profit{" "}
                    <span className={`font-semibold ${accountsProfit > 0 ? "text-over" : accountsProfit < 0 ? "text-under" : "text-text"}`}>
                      {accountsProfit > 0 ? "+" : accountsProfit < 0 ? "-" : ""}
                      {settings.currency}
                      {Math.abs(accountsProfit).toFixed(2)}
                    </span>
                  </>
                )}
              </span>
            )}
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-under">{error}</p>}
      <div className="mt-4 flex items-center gap-2">
        <button className="btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Add bet
        </button>
        <button className="btn-ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <span className="ml-auto text-[11px] text-muted">No alarm is set. It counts towards your profit straight away.</span>
      </div>
    </section>
  );
}
