"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";

/** Set a new password with a reset key from the owner, then go to the dashboard signed in. */
export function ResetForm() {
  const params = useSearchParams();
  const [code, setCode] = useState(() => params.get("key") ?? "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirm) return setError("The passwords don't match.");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(body?.error?.message ?? "Something went wrong. Please try again.");
        return;
      }
      window.location.replace("/");
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card w-full max-w-sm p-5">
      <div className="mb-1 flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent/15 text-accent">🏓</span>
        <h1 className="text-lg font-semibold">TT Alarms</h1>
      </div>
      <p className="mb-4 text-sm text-muted">Set a new password with the reset key the owner gave you. It works once.</p>

      <form onSubmit={submit} className="flex flex-col gap-3">
        <label>
          <span className="label">Reset key</span>
          <input
            className="input font-mono uppercase tracking-wider"
            aria-label="Reset key"
            placeholder="PR-XXXX-XXXX-XXXX"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            required
            autoFocus={!code}
          />
        </label>
        <label>
          <span className="label">New password</span>
          <input
            type="password"
            className="input"
            aria-label="New password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            minLength={8}
            required
            autoFocus={Boolean(code)}
          />
          <span className="mt-1 block text-[11px] text-muted">At least 8 characters. Your other devices are signed out.</span>
        </label>
        <label>
          <span className="label">Confirm new password</span>
          <input type="password" className="input" aria-label="Confirm new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
        </label>
        {error && (
          <p className="text-sm text-under" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Set password and sign in
        </button>
      </form>

      <p className="mt-4 text-center text-sm text-muted">
        <Link href="/login" className="text-accent hover:underline">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
