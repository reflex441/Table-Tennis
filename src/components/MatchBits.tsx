"use client";

import { formatCountdown, formatPct } from "@/lib/format";
import { useNow } from "./useNow";
import type { AlarmStatus } from "@/lib/types";
import { pickText, type Selection } from "@/lib/selection";

export function SelectionBadge({ selection, pointsLine }: { selection: Selection | null; pointsLine?: number | null }) {
  if (!selection) return <span className="chip bg-line/60 text-muted">NO PICK</span>;
  const style =
    selection === "OVER"
      ? "bg-over/15 text-over ring-1 ring-over/30"
      : selection === "UNDER"
        ? "bg-under/15 text-under ring-1 ring-under/30"
        : selection === "SWEEP"
          ? "bg-violet-500/15 text-violet-300 ring-1 ring-violet-400/30"
          : selection === "POINTS_SPREAD"
            ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-400/30"
            : selection === "ML"
              ? "bg-teal-500/15 text-teal-300 ring-1 ring-teal-400/30"
              : selection === "SET_OVER"
                ? "bg-lime-500/15 text-lime-300 ring-1 ring-lime-400/30"
                : selection === "SET_UNDER"
                  ? "bg-pink-500/15 text-pink-300 ring-1 ring-pink-400/30"
                  : "bg-amber-500/15 text-amber-300 ring-1 ring-amber-400/30";
  return <span className={`chip ${style}`}>{pickText(selection, pointsLine)}</span>;
}

/** A bot play's last line, "up to 77.5": past it, it's no longer a bot play. */
export function LineLimitChip({ limit, selection }: { limit: number | null | undefined; selection: Selection | null }) {
  if (limit == null || (selection !== "OVER" && selection !== "UNDER")) return null;
  const over = selection === "OVER";
  return (
    <span className="chip bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/40" title={`Bot play while the ${over ? "over" : "under"} line is ${limit} or ${over ? "lower" : "higher"}; past it, skip it`}>
      bot play {over ? "up" : "down"} to {limit}
    </span>
  );
}

/** Thin progress bar for a 0-100 percentage. */
export function PercentBar({ value, tone = "accent", label }: { value: number | null; tone?: "accent" | "over" | "under" | "edge"; label?: string }) {
  const v = value === null ? 0 : Math.max(0, Math.min(100, Math.abs(value)));
  const color =
    tone === "edge"
      ? value !== null && value < 0
        ? "bg-under"
        : v >= 40
          ? "bg-over"
          : v >= 20
            ? "bg-lime-400"
            : "bg-warn"
      : tone === "over"
        ? "bg-over"
        : tone === "under"
          ? "bg-under"
          : "bg-accent";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-line" role="meter" aria-valuenow={value ?? undefined} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className={`h-full rounded-full ${color} transition-[width]`} style={{ width: `${v}%` }} />
    </div>
  );
}

export function EdgeIndicator({ edge }: { edge: number | null }) {
  if (edge === null) return <span className="text-muted">–</span>;
  const tone = edge < 0 ? "text-under" : edge >= 40 ? "text-over" : edge >= 20 ? "text-lime-400" : "text-warn";
  return <span className={`font-semibold tabular ${tone}`}>{formatPct(edge)}</span>;
}

export function Countdown({ target, status }: { target: string; status?: AlarmStatus }) {
  const now = useNow();
  if (!now) return <span className="tabular text-muted">--:--</span>;
  const ms = new Date(target).getTime() - now;
  const soon = ms > 0 && ms < 10 * 60_000;
  const cls = ms <= 0 ? "text-muted" : soon ? "text-warn" : status === "CANCELLED" ? "text-muted" : "text-text";
  return <span className={`tabular font-mono text-sm font-semibold ${cls}`}>{formatCountdown(ms)}</span>;
}

const STATUS_STYLES: Record<AlarmStatus, string> = {
  SCHEDULED: "bg-accent/15 text-accent",
  SENDING: "bg-accent/15 text-accent",
  TRIGGERED: "bg-warn/15 text-warn",
  COMPLETED: "bg-line text-muted",
  CANCELLED: "bg-line text-muted line-through",
  FAILED: "bg-under/15 text-under",
};

const STATUS_LABEL: Record<AlarmStatus, string> = {
  SCHEDULED: "Scheduled",
  SENDING: "Sending",
  TRIGGERED: "Notified",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  FAILED: "Failed",
};

export function StatusBadge({ status }: { status: AlarmStatus }) {
  return <span className={`chip ${STATUS_STYLES[status]}`}>{STATUS_LABEL[status]}</span>;
}
