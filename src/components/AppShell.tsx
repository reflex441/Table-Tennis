"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Bell, LayoutDashboard, LogOut, Settings, Swords, Trophy, Upload, AlertTriangle, TrendingUp, Users, X } from "lucide-react";
import type { PublicUser } from "@/lib/auth/accounts";
import { signOut } from "@/lib/sign-out";
import { Avatar } from "./Avatar";
import { Onboarding } from "./Onboarding";
import { useNotifications } from "./NotificationProvider";
import { DateTime } from "luxon";
import { BasketballIcon } from "./nba/BasketballIcon";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/h2h", label: "Matchups", icon: Swords },
  { href: "/upload", label: "Upload", icon: Upload },
  { href: "/profit", label: "Profit", icon: TrendingUp },
  { href: "/nba", label: "NBA", icon: BasketballIcon },
  { href: "/leaderboard", label: "Leaderboard", icon: Trophy },
  { href: "/tailing", label: "Tailing", icon: Users },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({ children, dbError, user }: { children: React.ReactNode; dbError: boolean; user: PublicUser }) {
  const pathname = usePathname();
  if (pathname === "/login" || pathname === "/signup" || pathname === "/reset" || pathname === "/access") return <>{children}</>;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-line bg-bg/90 backdrop-blur supports-[backdrop-filter]:bg-bg/75">
        <div className="mx-auto flex h-12 max-w-6xl items-center gap-4 px-3 sm:px-4">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-accent/15 text-accent">🏓</span>
            <span>TT Alarms</span>
          </Link>
          <nav className="hidden items-center gap-1 sm:flex">
            {NAV.map(({ href, label, icon: Icon }) => {
              const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
              return (
                <Link
                  key={href}
                  href={href}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm ${active ? "bg-panel-2 text-text" : "text-muted hover:text-text"}`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <NotificationBell />
            <UserMenu user={user} />
          </div>
        </div>
      </header>

      {dbError && (
        <div className="border-b border-rose-900/60 bg-rose-950/40 px-4 py-2 text-center text-sm text-rose-200">
          <AlertTriangle className="mr-1 inline h-4 w-4" /> Cannot reach the database. Check DATABASE_URL and run the migrations (see README).
        </div>
      )}

      <main className="mx-auto w-full max-w-6xl flex-1 px-3 pb-24 pt-4 sm:px-4 sm:pb-10">{children}</main>

      <Onboarding user={user} />

      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden">
        <div className="grid grid-cols-8">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link key={href} href={href} className={`flex min-w-0 flex-col items-center gap-0.5 py-2 text-[10px] ${active ? "text-accent" : "text-muted"}`}>
                <Icon className="h-5 w-5" />
                <span className="max-w-full truncate">{label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

function NotificationBell() {
  const { notifications, unread, markAllRead, remove, clearAll } = useNotifications();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}
        className="relative grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-panel-2 hover:text-text"
        onClick={() => {
          setOpen((o) => !o);
          if (!open && unread) void markAllRead();
        }}
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-under px-1 text-[10px] font-bold text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="card absolute right-0 top-10 z-50 max-h-[70vh] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto bg-panel-2 shadow-2xl shadow-black/60">
          <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-panel-2 px-3 py-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted">Notifications</span>
            {notifications.length > 0 && (
              <button
                type="button"
                className="rounded-md px-2 py-0.5 text-xs text-muted hover:bg-line/60 hover:text-text"
                onClick={() => {
                  if (window.confirm("Delete all notifications?")) void clearAll();
                }}
              >
                Clear all
              </button>
            )}
          </div>
          {notifications.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted">No notifications yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {notifications.map((n) => (
                <li key={n.id} className="group/n relative">
                  <Link href={n.url} onClick={() => setOpen(false)} className="block py-2 pl-3 pr-9 hover:bg-line/50">
                    <div className="flex items-center justify-between gap-2">
                      <p className={`truncate text-sm ${n.readAt ? "text-text/80" : "font-semibold"}`}>{n.title}</p>
                      <span className="shrink-0 text-[10px] text-muted">{DateTime.fromISO(n.createdAt).toRelative()}</span>
                    </div>
                    <p className="mt-0.5 whitespace-pre-line text-xs text-muted">{n.body}</p>
                  </Link>
                  <button
                    type="button"
                    aria-label={`Delete notification: ${n.title}`}
                    title="Delete"
                    onClick={() => void remove(n.id)}
                    className="absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-line hover:text-under sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover/n:opacity-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function UserMenu({ user }: { user: PublicUser }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button aria-label="Account" aria-expanded={open} className="rounded-full hover:opacity-90" onClick={() => setOpen((o) => !o)}>
        <Avatar name={user.name} url={user.avatarUrl} size={32} />
      </button>
      {open && (
        <div className="card absolute right-0 top-10 z-50 w-64 bg-panel-2 p-1 shadow-2xl shadow-black/60">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <Avatar name={user.name} url={user.avatarUrl} size={36} />
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{user.name}</span>
              <span className="block truncate text-xs text-muted">{user.email}</span>
            </span>
          </div>
          <Link href="/settings" onClick={() => setOpen(false)} className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-line/50">
            <Settings className="h-4 w-4" /> Settings
          </Link>
          <button onClick={() => void signOut()} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-under hover:bg-line/50">
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
