"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, SpellCheck } from "lucide-react";
import { api } from "@/lib/client-api";
import { useNotifications } from "./NotificationProvider";
import type { NameIssue } from "@/lib/matching/name-check";

/** What you chose for one wrong name: a suggestion, or a name typed in ("" = not chosen). */
interface Choice {
  on: boolean;
  to: string;
  /** Typing your own instead of a suggestion. */
  own: boolean;
}

const OWN = "__own__";

/**
 * Settings card: finds player names in your matches that fit no BetsAPI player
 * (so those games get no H2H, stats or bot check), suggests the real ones, and
 * renames only the ones you tick.
 */
export function NameFixer() {
  const router = useRouter();
  const { notify } = useNotifications();
  const [result, setResult] = useState<{
    checked: number;
    issues: NameIssue[];
  } | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState<"check" | "fix" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setBusy("check");
    setError(null);
    try {
      const res = await api<{ checked: number; issues: NameIssue[] }>(
        "/api/names",
      );
      setResult(res);
      // Ticked to start with only when the suggestion has played the opponents: you confirm the rest yourself.
      setChoices(
        Object.fromEntries(
          res.issues.map((i) => [
            i.name,
            {
              on: Boolean(i.suggestions[0]?.meetings),
              to: i.suggestions[0]?.name ?? "",
              own: !i.suggestions.length,
            },
          ]),
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const chosen = (result?.issues ?? []).filter(
    (i) =>
      choices[i.name]?.on &&
      choices[i.name].to.trim() &&
      choices[i.name].to.trim() !== i.name,
  );
  const patch = (name: string, p: Partial<Choice>) =>
    setChoices((c) => ({ ...c, [name]: { ...c[name], ...p } }));

  const fix = async () => {
    if (!chosen.length) return;
    const list = chosen
      .map((i) => `${i.name} -> ${choices[i.name].to.trim()}`)
      .join("\n");
    if (
      !window.confirm(
        `Rename these players in all your matches?\n\n${list}\n\nA game that then turns out to be saved twice is combined into one.`,
      )
    )
      return;
    setBusy("fix");
    setError(null);
    try {
      const res = await api<{
        renamed: number;
        combined: number;
        skipped: { match: string; reason: string }[];
      }>("/api/names", {
        method: "POST",
        json: {
          fixes: chosen.map((i) => ({
            from: i.name,
            to: choices[i.name].to.trim(),
          })),
        },
      });
      const parts = [
        `${res.renamed} match${res.renamed === 1 ? "" : "es"} renamed`,
        res.combined ? `${res.combined} combined with the same game` : null,
      ].filter(Boolean);
      notify(
        "Names fixed",
        `${parts.join(", ")}.${res.skipped.length ? ` ${res.skipped.length} left as they were.` : ""}`,
      );
      if (res.skipped.length)
        setError(
          `Left as they were:\n${res.skipped.map((s) => `${s.match}: ${s.reason}`).join("\n")}`,
        );
      router.refresh();
      await check();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const row = (i: NameIssue) => {
    const c = choices[i.name] ?? { on: false, to: "", own: true };
    const pick = i.suggestions.find((s) => s.name === c.to);
    return (
      <li
        key={i.name}
        className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-center sm:gap-3"
      >
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={c.on}
            onChange={(e) => patch(i.name, { on: e.target.checked })}
            aria-label={`Fix ${i.name}`}
          />
          <span className="min-w-0">
            <span className="font-medium text-under">{i.name}</span>
            <span
              className="block truncate text-[11px] text-muted"
              title={i.opponents.join(", ")}
            >
              {i.matches} match{i.matches === 1 ? "" : "es"} · vs{" "}
              {i.opponents.slice(0, 3).join(", ")}
              {i.opponents.length > 3 ? ` +${i.opponents.length - 3}` : ""}
            </span>
          </span>
        </label>
        <div className="flex min-w-0 flex-col gap-1 sm:w-64">
          {i.suggestions.length > 0 && (
            <select
              className="input py-1.5"
              value={c.own ? OWN : c.to}
              onChange={(e) =>
                patch(
                  i.name,
                  e.target.value === OWN
                    ? { own: true, to: "", on: false }
                    : { own: false, to: e.target.value, on: true },
                )
              }
              aria-label={`Right name for ${i.name}`}
            >
              {i.suggestions.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                  {s.meetings ? ` (played them ${s.meetings}x)` : ""}
                </option>
              ))}
              <option value={OWN}>Type the name…</option>
            </select>
          )}
          {c.own && (
            <input
              className="input py-1.5"
              placeholder={
                i.suggestions.length
                  ? "Surname F."
                  : "No close match: type it (Surname F.)"
              }
              value={c.to}
              onChange={(e) =>
                patch(i.name, {
                  to: e.target.value,
                  on: e.target.value.trim().length > 1,
                })
              }
              aria-label={`Right name for ${i.name}`}
            />
          )}
          {!c.own && pick && !pick.meetings && (
            <span className="text-[11px] text-warn">
              Hasn&apos;t played these opponents: check it&apos;s right.
            </span>
          )}
        </div>
      </li>
    );
  };
  const close = result?.issues.filter((i) => i.suggestions.length) ?? [];
  const far = result?.issues.filter((i) => !i.suggestions.length) ?? [];

  return (
    <section className="card p-4">
      <h2 className="text-sm font-semibold">Player names</h2>
      <p className="mb-3 mt-0.5 text-xs text-muted">
        A misspelt name (from a screenshot or typed in) fits no BetsAPI player,
        so that game gets no H2H, O/U stats or bot check. Check your matches for
        them: you choose the right name for each, and nothing is renamed until
        you confirm.
      </p>
      <button
        type="button"
        className="btn-ghost"
        onClick={() => void check()}
        disabled={busy !== null}
      >
        {busy === "check" ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <SpellCheck className="h-4 w-4" />
        )}{" "}
        {result ? "Check again" : "Check names"}
      </button>

      {result && !result.issues.length && (
        <p className="mt-3 flex items-center gap-1.5 text-sm text-over">
          <CheckCircle2 className="h-4 w-4" /> All {result.checked} player names
          in your matches are BetsAPI players.
        </p>
      )}

      {result && result.issues.length > 0 && (
        <div className="mt-3 flex flex-col gap-2">
          <p className="text-xs text-muted">
            {result.issues.length} of {result.checked} names fit no BetsAPI
            player. Ticked: the suggestion has played their opponents.
          </p>
          {close.length > 0 && (
            <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
              {close.map(row)}
            </ul>
          )}
          {far.length > 0 && (
            <details className="rounded-lg border border-line">
              <summary className="cursor-pointer px-3 py-2 text-xs text-muted">
                {far.length} name{far.length === 1 ? "" : "s"} with no close
                BetsAPI player (a player BetsAPI doesn&apos;t have, or badly
                misread): type the right one
              </summary>
              <ul className="flex flex-col divide-y divide-line border-t border-line">
                {far.map(row)}
              </ul>
            </details>
          )}
          <div className="flex justify-end">
            <button
              type="button"
              className="btn-primary"
              onClick={() => void fix()}
              disabled={busy !== null || !chosen.length}
            >
              {busy === "fix" && <Loader2 className="h-4 w-4 animate-spin" />}{" "}
              Fix {chosen.length} name{chosen.length === 1 ? "" : "s"}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="mt-2 whitespace-pre-line rounded-lg bg-under/10 px-3 py-2 text-xs text-under">
          {error}
        </p>
      )}
    </section>
  );
}
