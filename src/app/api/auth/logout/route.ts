import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { endSession } from "@/lib/auth/sessions";

/** Sign this browser out: its session is ended on the server, not just the cookie removed. */
export async function POST() {
  try {
    await endSession(db(), (await cookies()).get(SESSION_COOKIE)?.value);
  } catch (err) {
    // Still remove the cookie: signing out must always work in the browser.
    console.error("[logout] couldn't end the session", err);
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
