"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DatabaseZap, Loader2 } from "lucide-react";
import { api } from "@/lib/client-api";
import type { FillBatch } from "@/lib/tt/fill-stats";

interface Totals {
  checked: number;
  total: number;
  filled: number;
  noH2H: number;
  diffs: number[];
  done: boolean;
}

const pct = (n: number, of: number) => `${Math.round((100 * n) / of)}%`;

/** Settings card: fills every match's missing O/U stats from the H2H as it was at the time, and shows how close that is to your screenshots' stats. */
export function StatsFiller() {
  const router = useRouter();
  const [t, setT] = useState<Totals | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setRunning(true);
    setError(null);
    let totals: Totals = { checked: 0, total: 0, filled: 0, noH2H: 0, diffs: [], done: false };
    setT(totals);
    try {
      let after: string | null = null;
      do {
        const b: FillBatch = await api<FillBatch>("/api/tt/fill-stats", { method: "POST", json: { after } });
        totals = {
          checked: totals.checked + b.checked,
          total: b.total ?? totals.total,
          filled: totals.filled + b.filled,
          noH2H: totals.noH2H + b.noH2H,
          diffs: [...totals.diffs, ...b.diffs],
          done: b.next === null,
        };
        setT(totals);
        after = b.next;
      } while (after);
      router.refresh();
    } catch (err) {
      setError(`${err instanceof Error ? err.message : String(err)} - run it again to carry on (filled matches are skipped).`);
    } finally {
      setRunning(false);
    }
  };

  const abs = t?.diffs.map((d) => Math.abs(d)) ?? [];
  const within = (n: number) => abs.filter((d) => d <= n).length;
  const sorted = [...abs].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;

  return (
    <section className="card p-4">
      <h2 className="text-sm font-semibold">Fill missing stats</h2>
      <p className="mb-3 mt-0.5 text-xs text-muted">
        Matches with no O/U stats (added by hand, or from a slip) get them from the two players&apos; H2H as it was when the match started: only games before it count,
        never later ones. Stats from your screenshots are kept. Fix player names first, so misspelt games aren&apos;t missed.
      </p>
      <button type="button" className="btn-ghost" onClick={() => void run()} disabled={running}>
        {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <DatabaseZap className="h-4 w-4" />} {t?.done ? "Run again" : "Fill missing stats"}
      </button>

      {t && (
        <div className="mt-3 flex flex-col gap-1.5 text-sm">
          <p className={t.done ? "" : "text-muted"}>
            {t.done ? "Done: " : `Checked ${t.checked}${t.total ? ` of ${t.total}` : ""} matches… `}
            <span className="text-over">{t.filled} filled</span>
            {t.noH2H > 0 && (
              <>
                {", "}
                <span className="text-warn">{t.noH2H} with no H2H</span>
                <span className="text-muted"> (a name that fits no BetsAPI player, a game BetsAPI doesn&apos;t list, or before its history)</span>
              </>
            )}
            .
          </p>
          {abs.length > 0 && (
            <p className="text-xs text-muted">
              How close: on {abs.length} matches that already had an O/U % from a screenshot, the H2H at the time gave{" "}
              <span className="text-text">{pct(within(5), abs.length)} within 5 points</span>, {pct(within(10), abs.length)} within 10 (typically {median} points off).
            </p>
          )}
        </div>
      )}
      {error && <p className="mt-2 rounded-lg bg-under/10 px-3 py-2 text-xs text-under">{error}</p>}
    </section>
  );
}
