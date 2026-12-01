import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle, jsonError } from "@/lib/api";
import { getCurrentSession } from "@/lib/auth/current";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { revokeOtherSessions, startSession } from "@/lib/auth/sessions";

/** "Sign out other devices": every sign-in of your account except this browser's is ended. */
export const DELETE = handle(async () => {
  const current = await getCurrentSession();
  if (!current) return jsonError(401, "unauthorized", "Sign in required.");
  const prisma = db();
  // A cookie from before sessions were stored can't be kept apart from the others: give this browser a new one.
  const fresh = current.sessionId ? null : await startSession(prisma, current.user.id);
  const ended = await revokeOtherSessions(prisma, current.user.id, current.sessionId ?? fresh!.sessionId);
  const res = NextResponse.json({ ended });
  if (fresh) res.cookies.set(SESSION_COOKIE, fresh.token, sessionCookieOptions);
  return res;
});
