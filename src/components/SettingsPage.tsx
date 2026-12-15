"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { Bell, BellOff, CheckCircle2, Eye, EyeOff, Info, KeyRound, Loader2, Send, Smartphone, Volume2, XCircle, Trash2 } from "lucide-react";
import { startSiren, unlockAudio } from "@/lib/siren";
import { SAVING_LABEL, type SavingLevel } from "@/lib/usage/budget";
import { ALARM_SOUNDS, ALARM_SOUND_LABEL } from "@/lib/alarm-sounds";
import { useSettings } from "./SettingsProvider";
import { useNotifications } from "./NotificationProvider";
import { ReminderPicker } from "./ReminderPicker";
import { api } from "@/lib/client-api";
import { currentEndpointId, detectPushState, subscribeToPush, unsubscribeFromPush, type PushState } from "@/lib/push-client";
import { formatMoney, formatUnits } from "@/lib/bets/profit";
import { fromLocalInputValue } from "@/lib/format";
import { DateTimeInput } from "./DateTimeInput";
import { ALL_TIME, changeTipsterUnitSize, type TipsterUnitSize } from "@/lib/bets/unit-size";
import { SUGGESTED_LEAGUES, isSafeUrl, normalizeLeague, type LeagueLink } from "@/lib/leagues";
import { signOut } from "@/lib/sign-out";
import type { PublicUser } from "@/lib/auth/accounts";
import { Avatar } from "./Avatar";
import { ReflexPongSorter } from "./ReflexPongSorter";
import { NameFixer } from "./NameFixer";
import { StatsFiller } from "./StatsFiller";
import { TUTORIAL_EVENT } from "./Onboarding";
import type { SettingsUpdate } from "@/lib/validation/settings";
import { useIsDesktopApp } from "@/lib/desktop-bridge";
import { DEFAULT_BOOKMAKERS, DEFAULT_TIPSTERS, type BookmakerAlias, type TipsterAlias } from "@/lib/nba/aliases";

interface Health {
  database: boolean;
  geminiConfigured: boolean;
  pushConfigured: boolean;
  schedulerMode: string;
  cronConfigured: boolean;
  /** Only with SCHEDULER_MODE=external (Vercel): when cron-job.org last called. */
  cronLastRunAt?: string | null;
  cronHealthy?: boolean;
  storage?: { usedBytes?: number; limitBytes?: number; screenshots?: number; screenshotBytes?: number; screenshotKeepHours: number };
  /** Vercel only: server CPU the app measured in the last 30 days, the allowance and the saving step. */
  cpu?: { usedMs: number; budgetMs: number; level: SavingLevel };
}

interface Device {
  id: string;
  createdAt: string;
  userAgent: string | null;
  deviceType: "desktop" | "mobile";
  active: boolean;
  failureCount: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  endpointHost: string;
  endpointId: string;
}

export function SettingsPage() {
  const { settings, update } = useSettings();
  const { notify } = useNotifications();
  const [saving, setSaving] = useState<string | null>(null);
  const [pushState, setPushState] = useState<PushState | "unknown">("unknown");
  const isDesktopApp = useIsDesktopApp();
  const [permission, setPermission] = useState<string>("unknown");
  const [health, setHealth] = useState<Health | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [thisDevice, setThisDevice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const refreshDevices = useCallback(async () => {
    const res = await api<{ subscriptions: Device[] }>("/api/push/subscriptions").catch(() => ({ subscriptions: [] }));
    setDevices(res.subscriptions);
    setThisDevice(await currentEndpointId());
  }, []);

  const removeDevice = async (d: Device) => {
    const mine = d.endpointId === thisDevice;
    if (!window.confirm(mine ? "Remove this device? It will stop getting notifications." : `Remove ${describeAgent(d.userAgent)}? It will stop getting notifications.`)) return;
    if (mine) await unsubscribeFromPush(); // also unsubscribes this browser, so it doesn't sign up again
    else await api(`/api/push/subscriptions/${d.id}`, { method: "DELETE" }).catch(() => {});
    await refreshPush();
    await refreshDevices();
  };

  const refreshPush = useCallback(async () => {
    setPushState(await detectPushState());
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [state, h, d] = await Promise.all([
        detectPushState(),
        api<Health>("/api/health").catch(() => null),
        api<{ subscriptions: Device[] }>("/api/push/subscriptions").catch(() => ({ subscriptions: [] as Device[] })),
      ]);
      if (cancelled) return;
      setPushState(state);
      setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
      setHealth(h);
      setDevices(d.subscriptions);
      setThisDevice(await currentEndpointId());
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async (patch: SettingsUpdate, key: string) => {
    setSaving(key);
    try {
      await update(patch);
    } catch (err) {
      notify("Could not save settings", err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  const enablePush = async () => {
    try {
      await subscribeToPush();
      notify("Notifications enabled on this device");
    } catch (err) {
      notify("Could not enable notifications", err instanceof Error ? err.message : String(err));
    }
    await refreshPush();
    await refreshDevices();
  };

  const disablePush = async () => {
    await unsubscribeFromPush();
    await refreshPush();
    await refreshDevices();
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const res = await api<{ pushConfigured: boolean; devices: number; sent: number; results: { ok: boolean; error: string | null }[] }>("/api/notifications/test", {
        method: "POST",
      });
      const failed = res.results.filter((r) => !r.ok);
      notify(
        "Test sent",
        !res.pushConfigured
          ? "Push is not configured on the server (VAPID keys missing) - only the in-app notification was sent."
          : `Push delivered to ${res.sent} of ${res.devices} device(s).${failed.length ? ` Errors: ${failed.map((f) => f.error).join("; ")}` : ""}`,
      );
      await refreshDevices();
    } catch (err) {
      notify("Test failed", err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <h1 className="text-xl font-semibold tracking-tight">Settings</h1>

      <GeminiKeySection />

      <Section title="Notifications on this device" description="Background notifications use the Web Push API and a service worker.">
        {isDesktopApp ? (
          <p className="flex items-center gap-1 text-sm text-over">
            <Bell className="h-4 w-4" /> Built in: the desktop app shows Windows notifications and rings alarms while it&apos;s running (also from the tray).
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {pushState === "subscribed" ? (
              <>
                <span className="flex items-center gap-1 text-over">
                  <Bell className="h-4 w-4" /> Subscribed
                </span>
                <button className="btn-ghost ml-auto" onClick={() => void disablePush()}>
                  <BellOff className="h-4 w-4" /> Disable on this device
                </button>
              </>
            ) : (
              <>
                <span className="flex items-center gap-1 text-muted">
                  <BellOff className="h-4 w-4" />
                  {pushState === "denied" && "Blocked in browser settings"}
                  {pushState === "unsupported" && "Not supported by this browser"}
                  {pushState === "ios-install" && "Add to Home Screen first (iOS)"}
                  {pushState === "prompt" && "Not enabled"}
                  {pushState === "unknown" && "Checking…"}
                </span>
                {pushState === "prompt" && (
                  <button className="btn-primary ml-auto" onClick={() => void enablePush()}>
                    <Bell className="h-4 w-4" /> Enable notifications
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {!isDesktopApp && <p className="mt-1 text-xs text-muted">Browser permission: {permission}</p>}

        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-ghost" disabled={testing} onClick={() => void sendTest()}>
            {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send test notification
          </button>
        </div>

        {devices.length > 0 && (
          <div className="mt-3">
            <span className="label">Subscribed devices</span>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {devices.map((d) => (
                <li key={d.id} className="flex items-start gap-2 px-2.5 py-2 text-xs">
                  <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate">
                      {d.endpointId === thisDevice && <span className="chip mr-1.5 bg-accent/15 text-accent">This device</span>}
                      {describeAgent(d.userAgent)} · {d.endpointHost}
                    </p>
                    <p className="text-muted">
                      {d.active ? "active" : "inactive (expired)"}
                      {d.lastSuccessAt ? ` · last delivered ${DateTime.fromISO(d.lastSuccessAt).toFormat("d LLL yyyy, h:mm a")}` : ""}
                      {d.failureCount ? ` · ${d.failureCount} failure(s)` : ""}
                    </p>
                    {d.lastError && <p className="truncate text-under">{d.lastError}</p>}
                  </div>
                  <button
                    className="btn-ghost shrink-0 px-2 py-1 text-[11px]"
                    title="Computers ring until you confirm the bet; phones get one normal notification"
                    onClick={async () => {
                      const next = d.deviceType === "mobile" ? "desktop" : "mobile";
                      await api(`/api/push/subscriptions/${d.id}`, { method: "PATCH", json: { deviceType: next } }).catch(() => {});
                      await refreshDevices();
                    }}
                  >
                    {d.deviceType === "mobile" ? "📱 Phone" : "💻 Computer"}
                  </button>
                  <button className="btn-ghost shrink-0 px-1.5 py-1 text-under hover:bg-under/10" onClick={() => void removeDevice(d)} aria-label={`Remove ${describeAgent(d.userAgent)}`} title="Remove this device">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      <Section
        title="Default reminder"
        description="How long before a match the alarm goes off. Used for every new match, and changing it moves all your scheduled alarms to the new time. You can still change a single match afterwards."
      >
        <ReminderPicker value={settings.defaultReminderMinutes} onChange={(m) => void save({ defaultReminderMinutes: m }, "reminder")} />
        {saving === "reminder" && <Saving />}
      </Section>

      <AlarmSection />

      <Section title="Notification preferences">
        <Toggle label="Browser push notifications" hint="Send reminders to subscribed devices, even when the app is closed." checked={settings.pushEnabled} onChange={(v) => void save({ pushEnabled: v }, "push")} />
        <Toggle label="In-app notifications" hint="Show reminders in the notification centre and as pop-ups while the app is open." checked={settings.inAppEnabled} onChange={(v) => void save({ inAppEnabled: v }, "inapp")} />
        <Toggle label="Alarm sound" hint="Siren on computers until you confirm the bet (phones never play it)." checked={settings.soundEnabled} onChange={(v) => void save({ soundEnabled: v }, "sound")} />
        <Toggle label="Include statistics" hint="Show the pick (OVER / UNDER / SWEEP), O/U and EDGE in the notification text." checked={settings.includeStatsInNotification} onChange={(v) => void save({ includeStatsInNotification: v }, "stats")} />
      </Section>

      <LeagueLinksSection />
      <NbaSection />

      <UnitsSection />

      <AverageOddsSection />

      <Section
        title="Bets you don't record"
        description="Scanning the bet slip later replaces the filled-in bet with what you actually bet (units, odds and result); marking it won or lost confirms it too. An auto-filled bet doesn't count towards your profit until then, and if it's never confirmed it's deleted with its match 3 days after the game - so a bot play you didn't bet on just disappears."
      >
        <Toggle
          label="Fill in the bet when the match starts"
          hint="A match with a pick (e.g. 1.5U OVER) that starts with no bet recorded gets that pick as its bet, with the match's units and odds, and moves to Pending. Not when you skipped or cancelled the alarm."
          checked={settings.autoRecordBets}
          onChange={(v) => void save({ autoRecordBets: v }, "autobets")}
        />
      </Section>

      <ReflexPongSorter />
      <NameFixer />
      <StatsFiller />

      <AccountSection />
      <InviteKeysSection />
      <AccountsSection />

      <Section title="Server status">
        {health ? (
          <>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            <Status ok={health.database} label="Database" />
            <Status ok={health.geminiConfigured} label="Gemini API key" />
            <Status ok={health.pushConfigured} label="Web Push (VAPID keys)" />
            <Status ok={health.schedulerMode !== "external" || health.cronConfigured} label={`Scheduler: ${health.schedulerMode}${health.schedulerMode === "external" ? (health.cronConfigured ? " (cron secret set)" : " (CRON_SECRET missing)") : ""}`} />
            {health.schedulerMode === "external" && (
              <Status
                ok={Boolean(health.cronHealthy)}
                label={
                  health.cronLastRunAt
                    ? `Alarm checker (cron-job.org): last ran ${DateTime.fromISO(health.cronLastRunAt).toRelative() ?? "recently"}`
                    : "Alarm checker (cron-job.org): has never run"
                }
              />
            )}
          </ul>
          {health.storage?.usedBytes !== undefined && health.storage.limitBytes !== undefined ? <StorageMeter storage={health.storage as Required<NonNullable<Health["storage"]>>} /> : null}
          {health.cpu ? <CpuMeter cpu={health.cpu} /> : null}
          {health.schedulerMode === "external" && !health.cronHealthy && (
            <p className="mt-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
              cron-job.org isn&apos;t calling the app, so alarms only fire while someone has the app open, and phones with the app closed get nothing. In cron-job.org,
              check the job runs every minute on <span className="font-mono">/api/cron/dispatch</span> with the header{" "}
              <span className="font-mono">Authorization: Bearer &lt;your CRON_SECRET&gt;</span>, and that its history shows status 200.
            </p>
          )}
          </>
        ) : (
          <p className="text-sm text-muted">Loading…</p>
        )}
      </Section>

      <Section title="What notifications can and cannot do">
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li>These are <b className="text-text">notifications, not phone alarms</b>: they won&apos;t ring continuously, and they respect Do Not Disturb / Focus modes and silent mode.</li>
          <li>Reminders are scheduled on the server, so they fire even when this page is closed — as long as the device has a push subscription and an internet connection.</li>
          <li><b className="text-text">iPhone/iPad</b>: Web Push works only on iOS/iPadOS 16.4+ after adding the app to the Home Screen and enabling notifications from the installed app.</li>
          <li><b className="text-text">Android</b>: Chrome/Firefox/Edge deliver push in the background, but battery-saver or aggressive app optimisation can delay delivery.</li>
          <li><b className="text-text">Desktop</b>: the browser usually has to be running (it can be in the background). macOS needs notifications allowed for the browser in System Settings.</li>
          <li>Pushes expire when the match starts, so a device that was offline won&apos;t get a stale reminder afterwards.</li>
          <li>Push needs HTTPS (localhost is allowed for development). Private/incognito windows usually can&apos;t receive push.</li>
        </ul>
      </Section>

    </div>
  );
}

function describeAgent(ua: string | null): string {
  if (!ua) return "Unknown browser";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""}`;
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="card p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {description && <p className="mb-3 mt-0.5 text-xs text-muted">{description}</p>}
      {!description && <div className="mb-2" />}
      {children}
    </section>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-1.5">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className={`mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-accent ${checked ? "bg-accent" : "bg-line"}`}>
        <span className={`h-4 w-4 rounded-full bg-white transition-transform ${checked ? "translate-x-4" : ""}`} />
      </span>
      <span>
        <span className="block text-sm">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}

function Status({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className="flex items-center gap-1.5">
      {ok ? <CheckCircle2 className="h-4 w-4 text-over" /> : <XCircle className="h-4 w-4 text-under" />}
      {label}
    </li>
  );
}

function Saving() {
  return <Loader2 className="ml-2 inline h-4 w-4 animate-spin text-muted" />;
}

/** Enter, test and remove the Gemini API key. The saved key is never sent back to the browser. */
function GeminiKeySection() {
  const { settings, update } = useSettings();
  const [draft, setDraft] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | "remove" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [available, setAvailable] = useState<string[]>([]);

  const test = async (apiKey?: string) => {
    setBusy("test");
    setResult(null);
    try {
      const res = await api<{ ok: true; model: string; available: string[] } | { ok: false; message: string; available?: string[] }>("/api/settings/gemini-test", {
        method: "POST",
        json: apiKey ? { apiKey } : {},
      });
      setResult(res.ok ? { ok: true, text: `Key works (${res.model}).` } : { ok: false, text: res.message });
      setAvailable(res.available ?? []);
      return res.ok;
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const saveKey = async () => {
    setBusy("save");
    setResult(null);
    try {
      await update({ geminiApiKey: draft.trim() });
      setDraft("");
      setShow(false);
      setResult({ ok: true, text: "Key saved." });
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const removeKey = async () => {
    if (!window.confirm("Remove the saved Gemini API key?")) return;
    setBusy("remove");
    setResult(null);
    try {
      await update({ geminiApiKey: null });
      setResult({ ok: true, text: "Key removed." });
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const source = settings.geminiKeySource;
  return (
    <Section title="Gemini API" description="Used to read your screenshots. Get a free key at aistudio.google.com/apikey.">
      <p className={`mb-3 flex items-center gap-1.5 text-sm ${source === "none" ? "text-warn" : "text-over"}`}>
        {source === "none" ? <Info className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
        {source === "settings" && <>Key saved ({settings.geminiKeyHint})</>}
        {source === "none" && <>No key yet — scanning won&apos;t work until you add one</>}
      </p>

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) void saveKey();
        }}
      >
        <div className="relative min-w-[16rem] flex-1">
          <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            type={show ? "text" : "password"}
            className="input pl-8 pr-9 font-mono"
            placeholder={source === "settings" ? "Paste a new key to replace it" : "Paste your API key (starts with AIza…)"}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-label="Gemini API key"
          />
          <button
            type="button"
            className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-text"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? "Hide key" : "Show key"}
          >
            {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        <button type="button" className="btn-ghost" disabled={!draft.trim() || busy !== null} onClick={() => void test(draft.trim())}>
          {busy === "test" && draft ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Test
        </button>
        <button type="submit" className="btn-primary" disabled={!draft.trim() || busy !== null}>
          {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save
        </button>
      </form>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {source !== "none" && !draft && (
          <button type="button" className="btn-ghost py-1 text-xs" disabled={busy !== null} onClick={() => void test()}>
            {busy === "test" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Test current key
          </button>
        )}
        {source === "settings" && (
          <button type="button" className="btn-danger py-1 text-xs" disabled={busy !== null} onClick={() => void removeKey()}>
            Remove saved key
          </button>
        )}
        {result && <span className={`text-xs ${result.ok ? "text-over" : "text-under"}`}>{result.text}</span>}
      </div>
      <ModelFields available={available} />

      <p className="mt-2 text-xs text-muted">
        Each account uses its own key. It is stored on the server, only used for your scans, and never shown again after saving.
      </p>
    </Section>
  );
}

/** Computer alarm: ring until the bet is confirmed. */
function AlarmSection() {
  const { settings, update } = useSettings();
  const [testing, setTesting] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [volume, setVolume] = useState(settings.alarmVolume);

  // Save the volume shortly after the slider stops moving.
  useEffect(() => {
    if (volume === settings.alarmVolume) return;
    const t = setTimeout(() => void update({ alarmVolume: volume }), 400);
    return () => clearTimeout(t);
  }, [volume, settings.alarmVolume, update]);

  const testAlarm = async () => {
    const ok = await unlockAudio();
    setBlocked(!ok);
    if (!ok) return;
    setTesting(true);
    const stop = startSiren(volume, settings.alarmSound);
    setTimeout(() => {
      stop();
      setTesting(false);
    }, 3000);
  };

  return (
    <Section
      title="Alarm on computers"
      description="On a computer, a reminder shows a full-screen alert and keeps ringing until you click &quot;I've placed the bet&quot;. Phones only get one normal notification."
    >
      <Toggle
        label="Ring until I confirm the bet"
        hint="Full-screen alert + continuous siren in the TT Alarms tab, and the computer's notification stays on screen with Bet placed / Skip buttons."
        checked={settings.ringUntilAck}
        onChange={(v) => void update({ ringUntilAck: v })}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Repeat the notification every</span>
        {[15, 30, 60].map((sec) => (
          <button
            key={sec}
            type="button"
            onClick={() => void update({ repeatSeconds: sec })}
            className={`rounded-md border px-2 py-1 text-xs ${settings.repeatSeconds === sec ? "border-accent bg-accent/15 text-accent" : "border-line bg-bg text-muted hover:text-text"}`}
          >
            {sec}s
          </button>
        ))}
        <span className="text-xs text-muted">(computers only, until you confirm or the match starts)</span>
      </div>
      <label className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <span className="text-muted">Alarm volume</span>
        <input
          type="range"
          min={1}
          max={100}
          step={1}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          className="w-48 accent-[var(--color-accent)]"
          aria-label="Alarm volume"
          aria-valuetext={`${volume}%`}
        />
        <span className="w-10 tabular text-xs text-muted">{volume}%</span>
      </label>
      <div className="mt-3">
        <span className="label">Alarm sound</span>
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Alarm sound">
          {ALARM_SOUNDS.map((snd) => (
            <button
              key={snd}
              type="button"
              role="radio"
              aria-checked={settings.alarmSound === snd}
              onClick={() => {
                void update({ alarmSound: snd });
                // Short preview of the sound.
                void unlockAudio().then((ok) => {
                  if (!ok) return setBlocked(true);
                  const stop = startSiren(volume, snd);
                  setTimeout(stop, 1600);
                });
              }}
              className={`rounded-lg border px-3 py-1.5 text-left text-xs ${
                settings.alarmSound === snd ? "border-accent bg-accent/15 text-accent" : "border-line bg-bg text-muted hover:text-text"
              }`}
            >
              <span className="block font-semibold">{ALARM_SOUND_LABEL[snd].label}</span>
              <span className="block text-[11px] opacity-80">{ALARM_SOUND_LABEL[snd].hint}</span>
            </button>
          ))}
        </div>
      </div>
      <p className="mt-2 text-xs text-muted">The volume and sound also apply to the in-app notification chime. Your computer&apos;s own volume still applies.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button className="btn-ghost" disabled={testing} onClick={() => void testAlarm()}>
          <Volume2 className="h-4 w-4" /> {testing ? "Ringing…" : "Test alarm sound"}
        </button>
        {blocked && <span className="text-xs text-warn">The browser blocked sound - click the button again.</span>}
      </div>
      <p className="mt-2 text-xs text-muted">
        Windows: if pop-ups don&apos;t appear, turn off &quot;Do not disturb&quot; (bell icon at the bottom right of the taskbar) or add your browser under Settings → System → Notifications → Set priority notifications. Keep a TT Alarms tab open on your computer (it can be in the background) - the siren plays from that tab. Websites can&apos;t play a continuous sound when the browser is closed; then you&apos;ll still get the repeating notification.
      </p>
    </Section>
  );
}

/** What one betting unit is worth; the Profit page shows units with this money amount next to them. */
function UnitsSection() {
  const { settings, update } = useSettings();
  const [size, setSize] = useState(String(settings.unitSize));
  const [currency, setCurrency] = useState(settings.currency);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const n = Number(size.replace(/[^\d.]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return setError("Enter how much 1 unit is worth, e.g. 10.");
    if (!currency.trim()) return setError("Enter a currency symbol, e.g. $.");
    setBusy(true);
    setError(null);
    try {
      const s = await update({ unitSize: Math.round(n * 100) / 100, currency: currency.trim() });
      setSize(String(s.unitSize));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div id="units" className="scroll-mt-16">
      <Section title="Units" description="Profit is tracked in units. Set what 1 unit is worth - the Profit page shows the money amount next to every unit figure.">
        <div className="flex flex-wrap items-end gap-2">
          <span className="pb-1.5 text-sm">1 unit =</span>
          <label className="w-16">
            <span className="label">Currency</span>
            <input className="input" value={currency} maxLength={4} onChange={(e) => setCurrency(e.target.value)} aria-label="Currency symbol" />
          </label>
          <label className="w-28">
            <span className="label">Amount</span>
            <input
              className="input tabular"
              inputMode="decimal"
              value={size}
              onChange={(e) => setSize(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void save()}
              aria-label="Value of one unit"
            />
          </label>
          <button className="btn-primary" disabled={busy} onClick={() => void save()}>
            {saved ? "Saved" : "Save"}
          </button>
        </div>
        {error && <p className="mt-1 text-xs text-under">{error}</p>}
        <p className="mt-2 text-xs text-muted">
          Example: a +2.5u day = {settings.currency}
          {(2.5 * settings.unitSize).toFixed(2)}. Bot plays default to the stake on the pick badge (&quot;1U OVER&quot; = 1 unit); personal plays default to
          1 unit. Raising your unit size later doesn&apos;t change your old bets: they keep what a unit was worth then (below), so what they paid
          stays the same. Units, ROI and win rate don&apos;t depend on it.
        </p>
        <UnitSizeHistory />
      </Section>
    </div>
  );
}

/**
 * When each unit size applied: bets before a change keep the old one. Added
 * by itself when you change the amount; an entry can be removed, or one added
 * (e.g. you changed it before this was kept).
 */
function UnitSizeHistory() {
  const { settings, update } = useSettings();
  const tz = settings.timezone;
  const history = settings.unitSizeHistory;
  const [adding, setAdding] = useState(false);
  const [until, setUntil] = useState(() => DateTime.now().setZone(tz).toFormat("yyyy-MM-dd'T'HH:mm"));
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const money = (n: number) => `${settings.currency}${n % 1 ? n.toFixed(2) : n}`;
  const when = (iso: string) => DateTime.fromISO(iso).setZone(tz).toFormat("ccc d LLL yyyy, h:mm a");

  const save = async (next: { until: string; unitSize: number }[]) => {
    setBusy(true);
    setError(null);
    try {
      await update({ unitSizeHistory: [...next].sort((a, b) => Date.parse(a.until) - Date.parse(b.until)) });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const iso = fromLocalInputValue(until, tz);
    const n = Number(amount.replace(/[^\d.]/g, ""));
    if (!iso) return setError("Enter the date and time it changed.");
    if (!Number.isFinite(n) || n <= 0) return setError("Enter what 1 unit was worth before then.");
    if (history.some((p) => p.until === iso)) return setError("There's already a change at that time.");
    if (await save([...history, { until: iso, unitSize: Math.round(n * 100) / 100 }])) {
      setAdding(false);
      setAmount("");
    }
  };

  if (!history.length && !adding) {
    return (
      <button className="mt-2 text-xs text-accent hover:underline" onClick={() => setAdding(true)}>
        Already changed your unit size before? Add what a unit was worth before then
      </button>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-line p-2">
      <p className="label">What a unit was worth</p>
      <ul className="divide-y divide-line text-sm">
        {history.map((p, i) => (
          <li key={p.until} className="flex items-center justify-between gap-2 py-1.5">
            <span>
              <span className="text-muted">{i === 0 ? "Bets before " : `${when(history[i - 1].until)} to `}</span>
              {when(p.until)}: <span className="font-semibold tabular">{money(p.unitSize)}</span>
            </span>
            <button
              className="rounded-md p-1 text-muted hover:text-under disabled:opacity-50"
              disabled={busy}
              onClick={() => void save(history.filter((_, j) => j !== i))}
              title="Remove: these bets use the next unit size instead"
              aria-label={`Remove ${money(p.unitSize)} before ${when(p.until)}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
        {history.length > 0 && (
          <li className="py-1.5">
            <span className="text-muted">From {when(history[history.length - 1].until)}: </span>
            <span className="font-semibold tabular">{money(settings.unitSize)}</span> <span className="text-muted">(now)</span>
          </li>
        )}
      </ul>
      {adding ? (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div>
            <span className="label">Bets before</span>
            <DateTimeInput value={until} onChange={setUntil} compact />
          </div>
          <label className="w-28">
            <span className="label">1 unit was</span>
            <input className="input tabular" inputMode="decimal" value={amount} placeholder="200" onChange={(e) => setAmount(e.target.value)} aria-label="What 1 unit was worth" />
          </label>
          <button className="btn-primary" disabled={busy} onClick={() => void add()}>
            Add
          </button>
          <button className="btn-ghost" disabled={busy} onClick={() => setAdding(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button className="mt-1 text-xs text-accent hover:underline" onClick={() => setAdding(true)}>
          Add an earlier unit size
        </button>
      )}
      {error && <p className="mt-1 text-xs text-under">{error}</p>}
    </div>
  );
}

/** Price every bet at one average odds value instead of each bet's own odds. */
function AverageOddsSection() {
  const { settings, update } = useSettings();
  const [draft, setDraft] = useState(String(settings.averageOdds));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const save = async (patch: SettingsUpdate) => {
    setBusy(true);
    setError(null);
    try {
      const s = await update(patch);
      setDraft(String(s.averageOdds));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveOdds = () => {
    const n = Number(draft.replace(",", "."));
    if (!Number.isFinite(n) || n <= 1) return setError("Enter decimal odds above 1.00, e.g. 1.85.");
    void save({ averageOdds: Math.round(n * 100) / 100 });
  };

  return (
    <Section
      title="Average odds"
      description="New uploads take their units from the pick badge (e.g. 1.5U OVER = 1.5u; 1u when there's no badge). When this is ticked they also get these odds, which you can change on the review screen. When you confirm a bet is placed you always enter the odds you actually got. Changing this setting never changes matches or bets you already have."
    >
      <Toggle
        label="Use average odds for bets without odds"
        hint={
          settings.useAverageOdds
            ? `New uploads get odds ${settings.averageOdds.toFixed(2)} (and the badge's units).`
            : "New uploads get no odds - add them yourself (units come from the badge)."
        }
        checked={settings.useAverageOdds}
        onChange={(v) => void save({ useAverageOdds: v })}
      />
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="w-28">
          <span className="label">Average odds</span>
          <input
            className="input tabular"
            inputMode="decimal"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && saveOdds()}
            aria-label="Average decimal odds"
          />
        </label>
        <button className="btn-primary" disabled={busy} onClick={saveOdds}>
          {saved ? "Saved" : "Save"}
        </button>
        {busy && <Saving />}
      </div>
      {error && <p className="mt-1 text-xs text-under">{error}</p>}
      <p className="mt-2 text-xs text-muted">
        Example: a 1u win at {settings.averageOdds.toFixed(2)} = {formatUnits(settings.averageOdds - 1)} (
        {formatMoney(settings.averageOdds - 1, settings.unitSize, settings.currency)}).
      </p>
    </Section>
  );
}

/** Main and backup Gemini models, saved on the server. */
function ModelFields({ available }: { available: string[] }) {
  const { settings, update } = useSettings();
  const [model, setModel] = useState(settings.geminiModel);
  const [backup, setBackup] = useState(settings.geminiFallbackModel);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = model.trim() !== settings.geminiModel || backup.trim() !== settings.geminiFallbackModel;

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const s = await update({ geminiModel: model, geminiFallbackModel: backup });
      setModel(s.geminiModel);
      setBackup(s.geminiFallbackModel);
      setMsg({ ok: true, text: "Models saved." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 flex flex-col gap-3">
      <label>
        <span className="label">Model</span>
        <input className="input font-mono" value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} aria-label="Gemini model" />
        <span className="mt-1 block text-xs text-muted">Use a Flash model, e.g. gemini-3.5-flash-lite or gemini-3.5-flash. Flash models are on the free tier.</span>
      </label>
      <label>
        <span className="label">Backup model</span>
        <input className="input font-mono" value={backup} onChange={(e) => setBackup(e.target.value)} spellCheck={false} aria-label="Backup Gemini model" />
        <span className="mt-1 block text-xs text-muted">
          Used automatically when the main model is busy or out of requests. Leave empty to turn off. Test connection lists the model names your key can use.
        </span>
      </label>
      {available.length > 0 && (
        <div>
          <span className="label">Models your key can use (click to use as the main model)</span>
          <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
            {available.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setModel(m)}
                className={`rounded-md border px-2 py-0.5 font-mono text-[11px] ${m === model.trim() ? "border-accent bg-accent/15 text-accent" : "border-line bg-bg text-muted hover:text-text"}`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex items-center gap-2">
        <button type="button" className="btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save models
        </button>
        {msg && <span className={`text-xs ${msg.ok ? "text-over" : "text-under"}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

/** Who is signed in, leaderboard visibility and sign out. */
function AccountSection() {
  const { settings, update } = useSettings();
  const router = useRouter();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void api<{ user: PublicUser | null }>("/api/auth/me")
      .then((r) => {
        if (cancelled || !r.user) return;
        setUser(r.user);
        setName(r.user.name);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const [picBusy, setPicBusy] = useState(false);
  const uploadPicture = async (file: File) => {
    setPicBusy(true);
    setMsg(null);
    try {
      const blob = await squareThumbnail(file, 256);
      const form = new FormData();
      form.append("file", new File([blob], "avatar.jpg", { type: "image/jpeg" }));
      const res = await fetch("/api/auth/me/avatar", { method: "POST", body: form });
      const body = (await res.json().catch(() => null)) as { user?: PublicUser; error?: { message?: string } } | null;
      if (!res.ok || !body?.user) throw new Error(body?.error?.message ?? "Upload failed.");
      setUser(body.user);
      setMsg({ ok: true, text: "Profile picture saved." });
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Couldn't use that picture." });
    } finally {
      setPicBusy(false);
    }
  };
  const removePicture = async () => {
    setPicBusy(true);
    try {
      const res = await api<{ user: PublicUser }>("/api/auth/me/avatar", { method: "DELETE" });
      setUser(res.user);
      router.refresh();
    } finally {
      setPicBusy(false);
    }
  };

  const signOutOthers = async () => {
    if (!window.confirm("Sign out of your account on every other device and browser? This one stays signed in.")) return;
    setMsg(null);
    try {
      await api("/api/auth/sessions", { method: "DELETE" });
      setMsg({ ok: true, text: "Every other device is signed out." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const saveName = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ user: PublicUser }>("/api/auth/me", { method: "PATCH", json: { name } });
      setUser(res.user);
      setName(res.user.name);
      setMsg({ ok: true, text: "Display name saved." });
      router.refresh(); // update the name in the account menu
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Account">
      {user && (
        <div className="flex flex-wrap items-center gap-3">
          <Avatar name={user.name} url={user.avatarUrl} size={56} />
          <div className="min-w-0 flex-1">
            <p className="text-sm">
              Signed in as <b>{user.name}</b> <span className="text-muted">({user.email})</span>
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <label className="btn-ghost cursor-pointer py-1 text-xs">
                {picBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} {user.avatarUrl ? "Change picture" : "Add profile picture"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/heic,image/heif"
                  className="sr-only"
                  aria-label="Profile picture"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void uploadPicture(f);
                  }}
                />
              </label>
              {user.avatarUrl && (
                <button type="button" className="btn-ghost py-1 text-xs" disabled={picBusy} onClick={() => void removePicture()}>
                  Remove picture
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {user && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void saveName();
          }}
        >
          <label className="min-w-[12rem] flex-1">
            <span className="label">Display name</span>
            <input className="input" aria-label="Display name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </label>
          <button type="submit" className="btn-primary" disabled={busy || !name.trim() || name.trim() === user.name}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save
          </button>
          {msg && <span className={`w-full text-xs ${msg.ok ? "text-over" : "text-under"}`}>{msg.text}</span>}
        </form>
      )}
      <p className="mt-1 text-xs text-muted">Shown in the app and on the leaderboard. Your email is never shown to others.</p>
      {user && <PasswordForm hasPassword={user.hasPassword} onSaved={() => setUser({ ...user, hasPassword: true })} />}
      <Toggle
        label="Show me on the leaderboard"
        hint="Your display name and results are shown - never your email, screenshots or bets. Turn off to hide yourself."
        checked={settings.showOnLeaderboard}
        onChange={(v) => void update({ showOnLeaderboard: v })}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={() => window.dispatchEvent(new Event(TUTORIAL_EVENT))}>
          Show the tutorial again
        </button>
        <button className="btn-ghost" onClick={() => void signOut()}>
          Sign out
        </button>
        <button className="btn-ghost" onClick={() => void signOutOthers()}>
          Sign out other devices
        </button>
      </div>
      <p className="mt-1 text-xs text-muted">
        Signing out also stops this browser getting your alarm notifications. Sign out other devices ends every other sign-in of your account (they keep getting
        notifications until you remove them under Subscribed devices). Changing your password does the same.
      </p>
    </Section>
  );
}

/** Set a password (an account that has none) or change it. */
function PasswordForm({ hasPassword, onSaved }: { hasPassword: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(!hasPassword);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    if (password !== confirm) return setMsg({ ok: false, text: "The new passwords don't match." });
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/auth/me/password", { method: "POST", json: { currentPassword: hasPassword ? current : null, password } });
      setMsg({ ok: true, text: hasPassword ? "Password changed." : "Password set - you can now sign in with your email and this password." });
      setCurrent("");
      setPassword("");
      setConfirm("");
      setOpen(false);
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3">
      {!hasPassword && (
        <p className="mb-2 rounded-md border border-warn/40 bg-warn/10 px-2 py-1.5 text-xs text-warn">
          Your account has no password yet. Set one now so you can sign in again.
        </p>
      )}
      {open ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {hasPassword && (
            <label className="min-w-[10rem] flex-1">
              <span className="label">Current password</span>
              <input type="password" className="input" aria-label="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
            </label>
          )}
          <label className="min-w-[10rem] flex-1">
            <span className="label">New password</span>
            <input type="password" className="input" aria-label="New password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
          </label>
          <label className="min-w-[10rem] flex-1">
            <span className="label">Confirm new password</span>
            <input type="password" className="input" aria-label="Confirm new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </label>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {hasPassword ? "Change password" : "Set password"}
          </button>
          {hasPassword && (
            <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
          )}
        </form>
      ) : (
        <button type="button" className="btn-ghost text-xs" onClick={() => setOpen(true)}>
          Change password
        </button>
      )}
      {msg && <p className={`mt-1 text-xs ${msg.ok ? "text-over" : "text-under"}`}>{msg.text}</p>}
    </div>
  );
}

interface Invite {
  id: string;
  code: string;
  createdAt: string;
  usedAt: string | null;
  usedBy: string | null;
}

interface Account {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
  online: boolean;
  bets: number;
  nbaBets: number;
  nbaTailing: boolean;
  isOwner: boolean;
}

/** Every registered account, with who can tail your NBA picks (only shown to the owner). */
function AccountsSection() {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The reset key just made (shown once, to send to that person).
  const [resetKey, setResetKey] = useState<{ name: string; code: string; expiresAt: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // Not the owner (403): the section stays hidden.
    void api<{ accounts: Account[] }>("/api/accounts")
      .then((r) => !cancelled && setAccounts(r.accounts))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  if (!accounts) return null;

  const toggleNba = async (a: Account) => {
    setBusy(a.id);
    setError(null);
    try {
      await api(`/api/accounts/${a.id}`, { method: "PATCH", json: { nbaTailing: !a.nbaTailing } });
      setAccounts((prev) => (prev ?? []).map((x) => (x.id === a.id ? { ...x, nbaTailing: !a.nbaTailing } : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const makeResetKey = async (a: Account) => {
    if (!window.confirm(`Make a password reset key for ${a.name}? Whoever has it can set ${a.name}'s password (once, within 7 days). Any earlier key for them stops working.`)) return;
    setBusy(a.id);
    setError(null);
    setCopiedKey(false);
    try {
      const { key } = await api<{ key: { code: string; expiresAt: string } }>(`/api/accounts/${a.id}/reset-key`, { method: "POST" });
      setResetKey({ name: a.name, ...key });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const resetLink = resetKey ? `${window.location.origin}/reset?key=${encodeURIComponent(resetKey.code)}` : "";
  const day = (iso: string | null) => (iso ? DateTime.fromISO(iso).toFormat("d LLL yyyy") : "never");
  const ago = (a: Account) => {
    const iso = a.lastSeenAt ?? a.lastLoginAt;
    return a.online ? "online now" : iso ? (DateTime.fromISO(iso).toRelative() ?? day(iso)) : "never";
  };

  return (
    <Section
      title={`Accounts (${accounts.length})`}
      description="Everyone who has registered, newest first. Only you can see this. Last visit is when they last used the site (hover it for the exact time and their last sign-in). NBA tailing lets that account see your NBA picks on the Tailing page and copy them. Reset key makes a one-time link that lets that person set a new password (forgotten passwords, or accounts that have none)."
    >
      <div className="-mx-1 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
            <tr>
              <th className="px-1 py-1.5 font-medium">Name</th>
              <th className="px-1 py-1.5 font-medium">Joined</th>
              <th className="px-1 py-1.5 font-medium">Last visit</th>
              <th className="px-1 py-1.5 text-right font-medium">Bets</th>
              <th className="px-1 py-1.5 text-right font-medium">NBA</th>
              <th className="px-1 py-1.5 text-right font-medium">NBA tailing</th>
              <th className="px-1 py-1.5 text-right font-medium">Password</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {accounts.map((a) => (
              <tr key={a.id}>
                <td className="max-w-[14rem] px-1 py-1.5">
                  <span className="block truncate font-medium">
                    {a.isOwner ? (
                      a.name
                    ) : (
                      <Link href={`/users/${a.id}`} className="hover:underline" title={`See ${a.name}'s bets`}>
                        {a.name}
                      </Link>
                    )}
                    {a.isOwner && <span className="ml-1 text-[11px] font-normal text-muted">(you)</span>}
                  </span>
                  <span className="block truncate text-[11px] text-muted">{a.email}</span>
                </td>
                <td className="whitespace-nowrap px-1 py-1.5 text-xs text-muted">{day(a.createdAt)}</td>
                <td
                  className="whitespace-nowrap px-1 py-1.5 text-xs text-muted"
                  title={`Last visit: ${a.lastSeenAt ? DateTime.fromISO(a.lastSeenAt).toFormat("d LLL yyyy, h:mm a") : "never"} · last sign-in: ${a.lastLoginAt ? DateTime.fromISO(a.lastLoginAt).toFormat("d LLL yyyy, h:mm a") : "never"}`}
                >
                  {a.online ? <span className="text-over">online now</span> : ago(a)}
                </td>
                <td className="px-1 py-1.5 text-right tabular">{a.bets}</td>
                <td className="px-1 py-1.5 text-right tabular">{a.nbaBets}</td>
                <td className="px-1 py-1.5 text-right">
                  {a.isOwner ? (
                    <span className="text-[11px] text-muted">your picks</span>
                  ) : (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={a.nbaTailing}
                      aria-label={`NBA tailing for ${a.name}`}
                      disabled={busy === a.id}
                      onClick={() => void toggleNba(a)}
                      className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors disabled:opacity-50 ${a.nbaTailing ? "bg-accent" : "bg-line"}`}
                    >
                      <span className={`h-4 w-4 rounded-full bg-white transition-transform ${a.nbaTailing ? "translate-x-4" : ""}`} />
                    </button>
                  )}
                </td>
                <td className="px-1 py-1.5 text-right">
                  {a.isOwner ? null : (
                    <button
                      type="button"
                      className="btn-ghost whitespace-nowrap px-2 py-0.5 text-[11px]"
                      disabled={busy === a.id}
                      onClick={() => void makeResetKey(a)}
                      title={`A one-time key ${a.name} can use to set a new password`}
                    >
                      Reset key
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {resetKey && (
        <div className="mt-3 rounded-lg border border-over/40 bg-over/10 p-2 text-xs">
          <p>
            Password reset key for <b>{resetKey.name}</b> - send them this link. It works once, until{" "}
            {DateTime.fromISO(resetKey.expiresAt).toFormat("d LLL yyyy")}, and signs them out everywhere else:
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <code className="min-w-0 break-all font-mono text-text">{resetLink}</code>
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => void navigator.clipboard.writeText(resetLink).then(() => setCopiedKey(true), () => setCopiedKey(false))}
            >
              {copiedKey ? "Copied" : "Copy link"}
            </button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-under">{error}</p>}
    </Section>
  );
}

/** The owner's one-time invite keys (only shown to the owner). */
function InviteKeysSection() {
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    // Not the owner (403): the section stays hidden.
    void api<{ invites: Invite[] }>("/api/invites")
      .then((r) => !cancelled && setInvites(r.invites))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  if (!invites) return null;

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(code);
    } catch {
      setCopied(null);
    }
  };
  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      const { invite } = await api<{ invite: Invite }>("/api/invites", { method: "POST" });
      setInvites((prev) => [invite, ...(prev ?? [])]);
      setFresh(invite.code);
      void copy(invite.code);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (inv: Invite) => {
    if (!window.confirm(`Cancel invite key ${inv.code}? It won't work any more.`)) return;
    try {
      await api(`/api/invites/${inv.id}`, { method: "DELETE" });
      setInvites((prev) => (prev ?? []).filter((i) => i.id !== inv.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const unused = invites.filter((i) => !i.usedAt);
  const used = invites.filter((i) => i.usedAt);
  const day = (iso: string) => DateTime.fromISO(iso).toFormat("d LLL yyyy");

  return (
    <Section title="Invite keys" description="New accounts need a key from you. Each key works once - send it to the person, they enter it when they create their account.">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void generate()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Generate key
        </button>
        {fresh && (
          <span className="flex items-center gap-2 rounded-md border border-over/40 bg-over/10 px-2 py-1">
            <code className="font-mono text-sm tracking-wider text-text">{fresh}</code>
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => void copy(fresh)}>
              {copied === fresh ? "Copied" : "Copy"}
            </button>
          </span>
        )}
      </div>
      {error && <p className="mt-2 text-xs text-under">{error}</p>}
      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-muted">Not used yet ({unused.length})</h3>
      {unused.length === 0 ? (
        <p className="text-xs text-muted">None - generate one when someone needs an account.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
          {unused.map((i) => (
            <li key={i.id} className="flex items-center gap-2 px-2 py-1.5 text-sm">
              <code className="font-mono tracking-wider">{i.code}</code>
              <span className="text-[11px] text-muted">made {day(i.createdAt)}</span>
              <span className="ml-auto flex gap-1">
                <button type="button" className="btn-ghost px-2 py-0.5 text-xs" onClick={() => void copy(i.code)}>
                  {copied === i.code ? "Copied" : "Copy"}
                </button>
                <button type="button" className="btn-ghost px-1.5 py-0.5 text-under hover:bg-under/10" onClick={() => void remove(i)} aria-label={`Cancel key ${i.code}`} title="Cancel this key">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {used.length > 0 && (
        <>
          <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-muted">Used ({used.length})</h3>
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {used.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-sm text-muted">
                <code className="font-mono tracking-wider line-through">{i.code}</code>
                <span className="text-xs">
                  used by <span className="text-text">{i.usedBy}</span> on {day(i.usedAt!)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

/** Bookmaker page per league; the player names on a match open it. */
function LeagueLinksSection() {
  const { settings, update } = useSettings();
  const initialRows = (): LeagueLink[] => {
    const saved = settings.leagueLinks;
    const have = new Set(saved.map((l) => normalizeLeague(l.league)));
    return [...saved, ...SUGGESTED_LEAGUES.filter((l) => !have.has(normalizeLeague(l))).map((league) => ({ league, url: "" }))];
  };
  const [rows, setRows] = useState<LeagueLink[]>(initialRows);
  const [competitions, setCompetitions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // League names from your matches, offered as suggestions.
  useEffect(() => {
    let cancelled = false;
    void api<{ matches: { competition: string | null }[] }>("/api/matches")
      .then((r) => {
        if (cancelled) return;
        const seen = new Map<string, string>();
        for (const m of r.matches) if (m.competition) seen.set(normalizeLeague(m.competition), m.competition);
        setCompetitions([...seen.values()].sort());
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const setRow = (i: number, patch: Partial<LeagueLink>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  const filled = rows.map((r) => ({ league: r.league.trim(), url: r.url.trim() })).filter((r) => r.league && r.url);
  const invalid = filled.find((r) => !isSafeUrl(r.url));

  const save = async () => {
    if (invalid) return setMsg({ ok: false, text: `The link for ${invalid.league} must be a full web address starting with https://` });
    setBusy(true);
    setMsg(null);
    try {
      await update({ leagueLinks: filled });
      setMsg({ ok: true, text: "League links saved." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="League links"
      description="Paste the Ladbrokes / Sportsbet table tennis page for each league. Clicking the player names on a match (or on the alarm) opens that league's page in a new tab."
    >
      <datalist id="league-names">
        {[...new Set([...SUGGESTED_LEAGUES, ...competitions])].map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <div className="flex flex-col gap-2">
        {rows.map((row, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <input
              className="input sm:w-44"
              list="league-names"
              placeholder="League, e.g. TT Cup"
              value={row.league}
              onChange={(e) => setRow(i, { league: e.target.value })}
              aria-label={`League ${i + 1} name`}
            />
            <input
              className="input min-w-0 flex-1 font-mono text-xs"
              inputMode="url"
              placeholder="https://www.ladbrokes.com.au/sports/table-tennis/..."
              value={row.url}
              onChange={(e) => setRow(i, { url: e.target.value })}
              aria-label={`${row.league || `League ${i + 1}`} link`}
            />
            <button type="button" className="btn-ghost px-2" onClick={() => setRows((r) => r.filter((_, j) => j !== i))} aria-label={`Remove ${row.league || "league"}`}>
              <XCircle className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={() => setRows((r) => [...r, { league: "", url: "" }])}>
          + Add league
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save links
        </button>
        {msg && <span className={`text-xs ${msg.ok ? "text-over" : "text-under"}`}>{msg.text}</span>}
      </div>
      <p className="mt-2 text-xs text-muted">
        League names are matched ignoring capitals and spaces, so &quot;TT Cup&quot; also matches &quot;TT CUP&quot;. Leagues without a link open the match details instead.
      </p>
    </Section>
  );
}

/** NBA: whose pick a sender is, and what bookmaker codes mean. */
function NbaSection() {
  const { settings, update } = useSettings();
  const [tipsters, setTipsters] = useState<TipsterAlias[]>(settings.nbaTipsters);
  const [books, setBooks] = useState<BookmakerAlias[]>(settings.nbaBookmakers);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    const t = tipsters.map((r) => ({ match: r.match.trim(), name: r.name.trim() })).filter((r) => r.match && r.name);
    const b = books.map((r) => ({ code: r.code.trim(), name: r.name.trim() })).filter((r) => r.code && r.name);
    setBusy(true);
    setMsg(null);
    try {
      await update({ nbaTipsters: t, nbaBookmakers: b });
      setTipsters(t);
      setBooks(b);
      setMsg({ ok: true, text: "Saved." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const pairs = <T extends object>(rows: T[], set: (rows: T[]) => void, keys: [keyof T, keyof T], placeholders: [string, string], labels: [string, string], empty: T) => (
    <div className="flex flex-col gap-1.5">
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2">
          <input
            className="input min-w-0 flex-1"
            placeholder={placeholders[0]}
            value={String(row[keys[0]] ?? "")}
            onChange={(e) => set(rows.map((r, j) => (j === i ? { ...r, [keys[0]]: e.target.value } : r)))}
            aria-label={`${labels[0]} ${i + 1}`}
          />
          <span className="text-muted">→</span>
          <input
            className="input min-w-0 flex-1"
            placeholder={placeholders[1]}
            value={String(row[keys[1]] ?? "")}
            onChange={(e) => set(rows.map((r, j) => (j === i ? { ...r, [keys[1]]: e.target.value } : r)))}
            aria-label={`${labels[1]} ${i + 1}`}
          />
          <button type="button" className="btn-ghost px-2" onClick={() => set(rows.filter((_, j) => j !== i))} aria-label={`Remove ${labels[0].toLowerCase()} ${i + 1}`}>
            <XCircle className="h-4 w-4" />
          </button>
        </div>
      ))}
      <button type="button" className="self-start text-[11px] text-accent hover:underline" onClick={() => set([...rows, empty])}>
        + Add
      </button>
    </div>
  );

  return (
    <Section title="NBA" description="Used when reading NBA pick screenshots. Anyone not listed is tracked under the name they post with (e.g. Tyvan).">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Tipsters · sender name contains → tipster</h3>
      {pairs(tipsters, setTipsters, ["match", "name"], ["Winible", "ADP"], ["Sender", "Tipster"], { match: "", name: "" })}
      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-muted">Bookmakers · code → bookmaker</h3>
      {pairs(books, setBooks, ["code", "name"], ["FD", "Sportsbet"], ["Code", "Bookmaker"], { code: "", name: "" })}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save
        </button>
        <a href="/nba?tutorial=1" className="btn-ghost">
          Show the NBA tutorial
        </a>
        <button
          type="button"
          className="btn-ghost"
          onClick={() => {
            setTipsters(DEFAULT_TIPSTERS);
            setBooks(DEFAULT_BOOKMAKERS);
            setMsg({ ok: true, text: "Built-in lists restored - press Save to keep them." });
          }}
        >
          Restore built-in lists
        </button>
        {msg && <span className={`text-xs ${msg.ok ? "text-over" : "text-under"}`}>{msg.text}</span>}
      </div>
      <TipsterUnitSizes known={tipsters.map((t) => t.name)} />
    </Section>
  );
}

/**
 * NBA: a different unit size for some tipsters (e.g. ADP $200, Tyvan $300).
 * From when it's set (their earlier bets keep what they paid), or for all
 * their bets. Saved straight away.
 */
function TipsterUnitSizes({ known }: { known: string[] }) {
  const { settings, update } = useSettings();
  const list = settings.nbaUnitSizes;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [tipster, setTipster] = useState("");
  const [amount, setAmount] = useState("");
  const [allBets, setAllBets] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const money = (n: number) => `${settings.currency}${n % 1 ? n.toFixed(2) : n}`;
  const day = (iso: string) => DateTime.fromISO(iso).setZone(settings.timezone).toFormat("d LLL yyyy");
  const parse = (v: string) => {
    const n = Number(v.replace(/[^\d.]/g, ""));
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
  };

  const save = async (next: TipsterUnitSize[]) => {
    setBusy(true);
    setError(null);
    try {
      await update({ nbaUnitSizes: next });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const name = tipster.trim();
    const n = parse(amount);
    if (!name) return setError("Enter the tipster, e.g. ADP.");
    if (!n) return setError("Enter what 1 unit is for them, e.g. 200.");
    if (list.some((t) => t.tipster.toLowerCase() === name.toLowerCase())) return setError(`${name} already has a unit size - change it above.`);
    const since = allBets ? ALL_TIME : new Date().toISOString();
    if (await save([...list, { tipster: name, unitSize: n, since, history: [] }])) {
      setTipster("");
      setAmount("");
      setAllBets(false);
    }
  };

  const change = async (t: TipsterUnitSize) => {
    const n = parse(drafts[t.tipster] ?? "");
    if (!n) return setError("Enter what 1 unit is, e.g. 300.");
    if (await save(list.map((x) => (x === t ? changeTipsterUnitSize(x, n, new Date()) : x)))) {
      setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== t.tipster)));
    }
  };

  return (
    <div className="mt-5" id="nba-units">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Unit size per tipster</h3>
      <p className="mb-2 text-xs text-muted">
        If you stake some tipsters differently (e.g. ADP {money(200)} a unit, Tyvan {money(300)}), their NBA bets are worth that much a unit in money.
        Tipsters not listed use your unit size ({money(settings.unitSize)}). Units, ROI and win rate stay the same.
      </p>
      {list.length > 0 && (
        <ul className="mb-2 divide-y divide-line rounded-lg border border-line text-sm">
          {list.map((t) => {
            const draft = drafts[t.tipster];
            return (
              <li key={t.tipster} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
                <span className="w-24 truncate font-semibold">{t.tipster}</span>
                <span className="text-muted">1u =</span>
                <input
                  className="input h-8 w-24 py-0.5 tabular"
                  inputMode="decimal"
                  value={draft ?? String(t.unitSize)}
                  onChange={(e) => setDrafts((d) => ({ ...d, [t.tipster]: e.target.value }))}
                  onKeyDown={(e) => e.key === "Enter" && draft !== undefined && void change(t)}
                  aria-label={`${t.tipster} unit size`}
                />
                {draft !== undefined && parse(draft) !== t.unitSize && (
                  <button className="btn-primary h-8 py-0.5" disabled={busy} onClick={() => void change(t)}>
                    Save
                  </button>
                )}
                <span className="text-[11px] text-muted">
                  {t.since === ALL_TIME ? "all their bets" : `from ${day(t.since)} (earlier bets: your unit size)`}
                  {t.history.map((h) => ` · ${money(h.unitSize)} before ${day(h.until)}`).join("")}
                </span>
                <button
                  className="ml-auto rounded-md p-1 text-muted hover:text-under disabled:opacity-50"
                  disabled={busy}
                  onClick={() => void save(list.filter((x) => x !== t))}
                  title="Remove: their bets use your unit size again"
                  aria-label={`Remove ${t.tipster}'s unit size`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="w-32">
          <span className="label">Tipster</span>
          <input className="input" list="nba-unit-tipsters" placeholder="ADP" value={tipster} onChange={(e) => setTipster(e.target.value)} aria-label="Tipster" />
          <datalist id="nba-unit-tipsters">
            {[...new Set(known.filter(Boolean))].map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
        </label>
        <label className="w-28">
          <span className="label">1 unit =</span>
          <input className="input tabular" inputMode="decimal" placeholder="200" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Tipster unit size" />
        </label>
        <label className="flex items-center gap-1.5 pb-2 text-xs text-muted">
          <input type="checkbox" checked={allBets} onChange={(e) => setAllBets(e.target.checked)} />
          Also for their earlier bets
        </label>
        <button className="btn-ghost" disabled={busy} onClick={() => void add()}>
          Add
        </button>
      </div>
      {error && <p className="mt-1 text-xs text-under">{error}</p>}
    </div>
  );
}

/** Centre-crop and resize a picture to a small square JPEG in the browser. */
async function squareThumbnail(file: File, size: number): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("This picture can't be read by the browser. Try a JPEG or PNG."));
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Couldn't process the picture.");
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't process the picture."))), "image/jpeg", 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

/** How full the database is (Supabase free plan: 500 MB, read-only when full). */
const hm = (ms: number) => {
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
};

/** Server time used (Vercel's free allowance) and the saving step it puts the apps in. */
function CpuMeter({ cpu }: { cpu: NonNullable<Health["cpu"]> }) {
  const pct = Math.min(100, (cpu.usedMs / cpu.budgetMs) * 100);
  const tone = cpu.level >= 3 ? "bg-under" : cpu.level >= 1 ? "bg-warn" : "bg-over";
  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between text-sm">
        <span>Server time (last 30 days)</span>
        <span className="tabular text-muted">
          <span className="font-semibold text-text">{hm(cpu.usedMs)}</span> of {hm(cpu.budgetMs)} ({pct < 1 ? pct.toFixed(1) : Math.round(pct)}%)
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-line" role="meter" aria-label="Server time used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.max(pct, 1)}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted">
        Vercel&apos;s free plan pauses the site past its monthly server time, so the app measures what it uses. As it fills up, open apps check the server less
        often (alarms keep working): at 35%, 55% and 75%. Saving mode: <span className="font-semibold text-text">{SAVING_LABEL[cpu.level]}</span>. An estimate - Vercel&apos;s
        Usage page has the exact figure.
      </p>
    </div>
  );
}

function StorageMeter({ storage }: { storage: Required<NonNullable<Health["storage"]>> }) {
  // No limit (a database of your own, not Supabase's free plan): just the size.
  if (!storage.limitBytes) {
    return (
      <div className="mt-3">
        <div className="flex items-baseline justify-between text-sm">
          <span>Storage</span>
          <span className="tabular text-muted">
            <span className="font-semibold text-text">{mb(storage.usedBytes)}</span> used (no limit)
          </span>
        </div>
        <p className="mt-1 text-xs text-muted">
          Screenshots: {storage.screenshots} ({mb(storage.screenshotBytes)}). Each is deleted {storage.screenshotKeepHours / 24 === 1 ? "a day" : `${storage.screenshotKeepHours} hours`} after its
          match; your matches and bets are kept.
        </p>
      </div>
    );
  }
  const pct = Math.min(100, (storage.usedBytes / storage.limitBytes) * 100);
  const tone = pct >= 90 ? "bg-under" : pct >= 70 ? "bg-warn" : "bg-over";
  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between text-sm">
        <span>Storage</span>
        <span className="tabular text-muted">
          <span className="font-semibold text-text">{mb(storage.usedBytes)}</span> of {mb(storage.limitBytes)} ({pct < 1 ? pct.toFixed(1) : Math.round(pct)}%)
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-line" role="meter" aria-label="Database storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.max(pct, 1)}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted">
        Screenshots: {storage.screenshots} ({mb(storage.screenshotBytes)}). Each is deleted {storage.screenshotKeepHours / 24 === 1 ? "a day" : `${storage.screenshotKeepHours} hours`} after its
        match; your matches and bets are kept.
        {pct >= 90 && " Almost full: when it's full the database becomes read-only and new bets can't be saved."}
      </p>
    </div>
  );
}
