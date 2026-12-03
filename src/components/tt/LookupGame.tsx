"use client";

import { useEffect, useState } from "react";
import { DateTime } from "luxon";
import { Loader2, Search, X } from "lucide-react";
import type { TtMatchDetail } from "@/lib/tt/queries";
import { COMPETITIONS, type Competition } from "@/lib/leagues";
import { api } from "@/lib/client-api";
import { fromLocalInputValue } from "@/lib/format";
import { useSettings } from "../SettingsProvider";
import { DateTimeInput } from "../DateTimeInput";

interface Picked {
  id: number;
  name: string;
  league: string | null;
}

/**
 * A game your bookmaker has that BetsAPI doesn't list: pick the two players
 * (from the stored matches) and the start, and it opens like any other game,
 * with its H2H, bot play check and Add alarm.
 */
export function LookupGame({ onFound, onClose }: { onFound: (detail: TtMatchDetail) => void; onClose: () => void }) {
  const { settings } = useSettings();
  const tz = settings.timezone;
  const [p1, setP1] = useState<Picked | null>(null);
  const [p2, setP2] = useState<Picked | null>(null);
  const [startsAt, setStartsAt] = useState(() => DateTime.now().setZone(tz).plus({ minutes: 30 }).startOf("minute").toFormat("yyyy-MM-dd'T'HH:mm"));
  const [league, setLeague] = useState<"" | Competition>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    const time = fromLocalInputValue(startsAt, tz);
    if (!p1 || !p2 || !time) return;
    setBusy(true);
    setError(null);
    try {
      const q = new URLSearchParams({ home: String(p1.id), away: String(p2.id), time, ...(league ? { league } : {}) });
      onFound(await api<TtMatchDetail>(`/api/tt/lookup?${q}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Look up a game</h2>
          <p className="text-xs text-muted">
            For a game your bookmaker has that BetsAPI doesn&apos;t list: its H2H, bot play check and Add alarm, from both players&apos; stored matches.
          </p>
        </div>
        <button type="button" className="rounded p-1 text-muted hover:text-text" aria-label="Close" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-2 grid items-end gap-2 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto]">
        <PlayerPicker label="Player 1" value={p1} onChange={setP1} />
        <PlayerPicker label="Player 2" value={p2} onChange={setP2} />
        <div>
          <span className="label">Starts ({tz})</span>
          <DateTimeInput value={startsAt} onChange={setStartsAt} label="Start time" compact />
        </div>
        <label>
          <span className="label">League</span>
          <select className="input py-1.5" value={league} onChange={(e) => setLeague(e.target.value as "" | Competition)} aria-label="League">
            <option value="">{p1?.league ? `Auto (${p1.league})` : "Auto"}</option>
            {COMPETITIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn-primary" disabled={!p1 || !p2 || p1.id === p2.id || busy} onClick={() => void go()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Look up
        </button>
      </div>
      {p1 && p2 && p1.id === p2.id && <p className="mt-1 text-xs text-under">Pick two different players.</p>}
      {error && <p className="mt-1 text-xs text-under">{error}</p>}
    </div>
  );
}

/** Type a name, pick the player from the stored matches. */
function PlayerPicker({ label, value, onChange }: { label: string; value: Picked | null; onChange: (p: Picked | null) => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<Picked[] | null>(null);

  useEffect(() => {
    if (value) return;
    const timer = window.setTimeout(() => {
      if (q.trim().length < 2) {
        setList(null);
        return;
      }
      api<{ players: Picked[] }>(`/api/tt/players?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setList(r.players))
        .catch(() => setList([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [q, value]);

  if (value) {
    return (
      <div>
        <span className="label">{label}</span>
        <p className="flex items-center justify-between gap-2 rounded-lg border border-line bg-panel-2 px-2.5 py-1.5 text-sm">
          <span className="truncate">
            {value.name}
            {value.league && <span className="ml-1 text-xs text-muted">{value.league}</span>}
          </span>
          <button
            type="button"
            className="text-muted hover:text-text"
            aria-label={`Change ${label}`}
            onClick={() => {
              onChange(null);
              setQ("");
              setList(null);
            }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </p>
      </div>
    );
  }
  return (
    <div className="relative">
      <label>
        <span className="label">{label}</span>
        <input className="input py-1.5" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Minda" autoComplete="off" />
      </label>
      {list && (
        <ul className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-line bg-panel py-1 shadow-xl shadow-black/40">
          {list.length === 0 ? (
            <li className="px-2.5 py-1.5 text-xs text-muted">No stored player matches that.</li>
          ) : (
            list.map((p) => (
              <li key={p.id}>
                <button type="button" className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm hover:bg-panel-2" onClick={() => onChange(p)}>
                  <span className="truncate">{p.name}</span>
                  {p.league && <span className="shrink-0 text-[10px] text-muted">{p.league}</span>}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
