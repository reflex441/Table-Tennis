"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Pencil, RotateCcw, Trash2, CheckCheck, BellRing, CheckCircle2 } from "lucide-react";
import type { MatchDTO } from "@/lib/types";
import { formatDayLabel, formatPct, formatReminder, formatTime } from "@/lib/format";
import { Countdown, EdgeIndicator, LineLimitChip, PercentBar, SelectionBadge, StatusBadge } from "./MatchBits";
import { useNow } from "./useNow";
import { BetPanel, PlacedForm, PlayTypeChip, playUnits } from "./BetBits";
import { MatchNames } from "./MatchNames";
import { ScreenshotViewer } from "./ScreenshotViewer";

export interface MatchCardActions {
  onReactivate: (m: MatchDTO) => Promise<void>;
  onComplete: (m: MatchDTO) => Promise<void>;
  /** Bet already placed: record it, no notification, move to Pending. */
  onPlaced: (m: MatchDTO, bet: { stake: number; odds: number }) => Promise<void>;
  onDelete: (m: MatchDTO) => Promise<void>;
  /** The match changed (e.g. its bet was recorded or settled). */
  onUpdate: (m: MatchDTO) => void;
}

export function MatchCard({ match, timezone, actions, highlight }: { match: MatchDTO; timezone: string; actions: MatchCardActions; highlight?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [placing, setPlacing] = useState(false);
  const router = useRouter();
  const now = useNow();
  const s = match.statistics;
  const alarm = match.alarm;
  const status = alarm?.status ?? "SCHEDULED";
  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const hasShot = match.screenshotIds.length > 0;
  const title = `${match.player1} vs ${match.player2}`;
  // Clicking the card (not a button, link or field) shows the screenshot it came from.
  const onCardClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("a, button, input, select, textarea, label, [role=dialog]")) return;
    if (window.getSelection()?.toString()) return;
    if (hasShot) setViewing(true);
    else router.push(`/matches/${match.id}`);
  };

  return (
    <article
      id={`match-${match.id}`}
      onClick={onCardClick}
      title={hasShot ? "Click to see the screenshot" : "Click for match details"}
      className={`card group relative flex cursor-pointer flex-col gap-1.5 p-3 transition-colors hover:border-muted/40 ${highlight ? "ring-2 ring-accent" : ""} ${status === "CANCELLED" ? "opacity-70" : ""}`}
    >
      {viewing && <ScreenshotViewer ids={match.screenshotIds} title={title} onClose={() => setViewing(false)} />}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <MatchNames match={match} className="text-[15px] font-semibold leading-tight" />
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            <PlayTypeChip playType={match.playType} reflexPong={match.reflexPong} />
            {match.copiedFrom && (
              <span className="chip shrink-0 bg-accent/10 text-accent" title={`Copied from ${match.copiedFrom.name}`}>
                from {match.copiedFrom.name}
              </span>
            )}
            <span className="truncate">{match.competition ?? "Unknown competition"}</span>
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Countdown target={match.startsAt} status={status} />
          <div className="flex items-center gap-1">
            <AckBadge match={match} now={now} />
            {/* A finished alarm with an unsettled bet is "Pending", not "Completed". */}
            {!(match.bet?.result === "PENDING" && status === "COMPLETED") && <StatusBadge status={status} />}
          </div>
        </div>
      </div>

      <p className="text-xs text-text/90">
        <span className="font-medium tabular">{formatTime(match.startsAt, timezone)}</span> {formatDayLabel(match.startsAt, timezone)}
        {alarm && (
          <>
            <span className="text-muted"> · </span>
            <span className="inline-flex items-center gap-1 text-muted">
              <BellRing className="h-3 w-3" /> {formatReminder(alarm.reminderMinutes)}
            </span>
          </>
        )}
      </p>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="chip bg-panel-2 font-semibold tabular text-text" title="Units for this play">
          {playUnits(match)}U
        </span>
        <SelectionBadge selection={s.selection} pointsLine={s.pointsLine} />
        <LineLimitChip limit={s.lineLimit} selection={s.selection} />
        <span className="text-line">|</span>
        <span className="text-muted">
          O/U: <span className="tabular text-text">{s.ouStats ?? "–"}</span>
          {s.ouHitRate !== null && <span className="tabular text-text"> - {formatPct(s.ouHitRate)}</span>}
        </span>
        <span className="text-line">|</span>
        <span className="text-muted">
          EDGE: <EdgeIndicator edge={s.edge} />
        </span>
      </div>

      {(s.ouHitRate !== null || s.edge !== null) && (
        <div className="grid grid-cols-2 gap-3 pt-0.5">
          <PercentBar value={s.ouHitRate} tone={s.selection === "UNDER" ? "under" : "over"} label="O/U hit rate" />
          <PercentBar value={s.edge} tone="edge" label="Edge" />
        </div>
      )}

      {(match.bet || status !== "CANCELLED") && (
        <div className="border-t border-line/60 pt-1.5">
          <BetPanel match={match} onChange={actions.onUpdate} />
        </div>
      )}

      {alarm?.lastError && (status === "FAILED" || status === "TRIGGERED") && (
        <p className="rounded-md bg-under/10 px-2 py-1 text-[11px] text-under">{alarm.lastError}</p>
      )}

      {placing && (
        <PlacedForm
          match={match}
          busy={busy}
          onCancel={() => setPlacing(false)}
          onConfirm={(bet) =>
            void run(async () => {
              await actions.onPlaced(match, bet);
              setPlacing(false);
            })()
          }
        />
      )}

      <div className="mt-0.5 flex items-center justify-end gap-1">
        {(status === "SCHEDULED" || status === "SENDING" || status === "TRIGGERED") && !placing && (
          <button
            className="btn-ghost border-over/40 px-2 py-1 text-xs text-over hover:bg-over/10"
            disabled={busy}
            onClick={() => setPlacing(true)}
            title="Already placed the bet: record it, skip the notification and move this match to Pending"
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> Bet placed
          </button>
        )}
        <Link href={`/matches/${match.id}?edit=1`} className="btn-ghost px-2 py-1 text-xs" aria-label="Edit">
          <Pencil className="h-3.5 w-3.5" /> Edit
        </Link>
        {(status === "CANCELLED" || status === "FAILED") && new Date(match.startsAt).getTime() > now && (
          <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={run(() => actions.onReactivate(match))}>
            <RotateCcw className="h-3.5 w-3.5" /> Reactivate
          </button>
        )}
        {(status === "TRIGGERED" || status === "FAILED") && (
          <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={run(() => actions.onComplete(match))}>
            <CheckCheck className="h-3.5 w-3.5" /> Done
          </button>
        )}
        <button
          className="btn-danger px-2 py-1 text-xs"
          disabled={busy}
          aria-label="Delete"
          onClick={run(async () => {
            if (window.confirm(`Delete ${match.player1} vs ${match.player2} and its alarm?`)) await actions.onDelete(match);
          })}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </article>
  );
}

/** "Bet placed" / "Skipped" once confirmed; "Ringing" while waiting for confirmation. */
function AckBadge({ match, now }: { match: MatchDTO; now: number }) {
  const alarm = match.alarm;
  if (!alarm) return null;
  if (alarm.ackAction === "placed") return <span className="chip bg-over/15 text-over">Bet placed ✓</span>;
  if (alarm.ackAction === "skipped") return <span className="chip bg-line text-muted">Skipped</span>;
  if (alarm.status === "TRIGGERED" && now > 0 && new Date(match.startsAt).getTime() > now) {
    return <span className="chip animate-pulse bg-under/20 text-under">Ringing</span>;
  }
  return null;
}
