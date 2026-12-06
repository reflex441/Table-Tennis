"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { Loader2 } from "lucide-react";
import { api } from "@/lib/client-api";
import { formatUnits } from "@/lib/bets/profit";
import { BOT_IS_OVER_UNDER, pickText } from "@/lib/selection";
import type { ReflexRow } from "@/lib/bets/reflex-sort";
import { ResultChip } from "./BetBits";
import { useNotifications } from "./NotificationProvider";
import { useSettings } from "./SettingsProvider";

type PlayType = "BOT" | "PERSONAL";
const key = (r: { matchId: string; leg: number | null }) => `${r.matchId}:${r.leg ?? "-"}`;

/**
 * Settings card, shown only while you have plays with the old Reflex Pong
 * label: choose Bot or Personal for each (suggested from the pick), then sort
 * them all at once.
 */
export function ReflexPongSorter() {
  const router = useRouter();
  const { notify } = useNotifications();
  const { settings } = useSettings();
  const [rows, setRows] = useState<ReflexRow[] | null>(null);
  const [choice, setChoice] = useState<Record<string, PlayType>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = (list: ReflexRow[]) => {
    setRows(list);
    setChoice(Object.fromEntries(list.map((r) => [key(r), r.suggested])));
  };
  const load = async () => show((await api<{ rows: ReflexRow[] }>("/api/reflex-pong")).rows);
  useEffect(() => {
    let live = true;
    api<{ rows: ReflexRow[] }>("/api/reflex-pong")
      .then((res) => live && show(res.rows))
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, []);

  if (!rows?.length && !error) return null;

  const counts = (rows ?? []).reduce((c, r) => ({ ...c, [choice[key(r)]]: (c[choice[key(r)]] ?? 0) + 1 }), {} as Record<PlayType, number>);
  const sort = async () => {
    if (!rows?.length) return;
    if (!window.confirm(`Sort these ${rows.length} Reflex Pong picks: ${counts.BOT ?? 0} as Bot plays and ${counts.PERSONAL ?? 0} as Personal plays?`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ sorted: number; bot: number; personal: number }>("/api/reflex-pong", {
        method: "POST",
        json: { choices: rows.map((r) => ({ matchId: r.matchId, leg: r.leg, playType: choice[key(r)] })) },
      });
      notify("Reflex Pong plays sorted", `${res.bot} bot, ${res.personal} personal.`);
      router.refresh();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card p-4">
      <h2 className="text-sm font-semibold">Sort your Reflex Pong plays</h2>
      <p className="mb-3 mt-0.5 text-xs text-muted">
        The Reflex Pong category is gone. Choose Bot or Personal for each of these (suggested from the pick: Over / Under as Bot, anything else as Personal). Nothing changes until you press Sort; until then they count as shown under Now.
      </p>
      {rows && rows.length > 0 && (
        <>
          <div className="max-h-[28rem] overflow-auto rounded-lg border border-line">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-panel text-muted">
                <tr>
                  <th className="px-2 py-1.5 font-medium">Match</th>
                  <th className="px-2 py-1.5 text-right font-medium">Bet</th>
                  <th className="px-2 py-1.5 font-medium">Now</th>
                  <th className="px-2 py-1.5 font-medium">Sort as</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => {
                  const k = key(r);
                  return (
                    <tr key={k}>
                      <td className="max-w-[16rem] px-2 py-1.5">
                        <span className="block truncate font-medium">
                          {r.player1} vs {r.player2}
                        </span>
                        <span className="block truncate text-[11px] text-muted">
                          {DateTime.fromISO(r.startsAt).setZone(settings.timezone).toFormat("d LLL, h:mm a")}
                          {r.selection ? ` · ${pickText(r.selection, r.pointsLine)}` : " · no pick"}
                          {r.leg !== null ? ` · split pick ${r.leg + 1}` : ""}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        <span className="tabular">{r.stake !== null ? formatUnits(r.stake, false) : "–"}</span>
                        {r.odds ? <span className="text-muted"> @ {r.odds.toFixed(2)}</span> : null}
                        {r.result && (
                          <span className="ml-1.5">
                            <ResultChip result={r.result} />
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-muted">{r.playType === "BOT" ? "Bot" : "Personal"}</td>
                      <td className="px-2 py-1.5">
                        <div className="flex w-fit rounded-lg border border-line p-0.5" role="radiogroup" aria-label={`Sort ${r.player1} vs ${r.player2} as`}>
                          {(["BOT", "PERSONAL"] as const).map((t) => (
                            <button
                              key={t}
                              type="button"
                              role="radio"
                              aria-checked={choice[k] === t}
                              disabled={t === "BOT" && !r.canBeBot}
                              title={t === "BOT" && !r.canBeBot ? BOT_IS_OVER_UNDER : undefined}
                              onClick={() => setChoice((c) => ({ ...c, [k]: t }))}
                              className={`rounded-md px-2 py-0.5 disabled:cursor-not-allowed disabled:opacity-30 ${
                                choice[k] === t ? (t === "BOT" ? "bg-violet-500/20 font-semibold text-violet-300" : "bg-amber-500/15 font-semibold text-amber-300") : "text-muted hover:text-text"
                              }`}
                            >
                              {t === "BOT" ? "Bot" : "Personal"}
                            </button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-end gap-3">
            <span className="text-xs text-muted">
              {counts.BOT ?? 0} bot · {counts.PERSONAL ?? 0} personal
            </span>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void sort()}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Sort {rows.length} pick{rows.length === 1 ? "" : "s"}
            </button>
          </div>
        </>
      )}
      {error && <p className="mt-2 whitespace-pre-line rounded-lg bg-under/10 px-3 py-2 text-xs text-under">{error}</p>}
    </section>
  );
}
