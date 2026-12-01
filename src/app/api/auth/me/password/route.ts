import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle, jsonError, parseJson } from "@/lib/api";
import { setPassword } from "@/lib/auth/accounts";
import { clientIp, rateLimited } from "@/lib/auth/rate-limit";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { revokeOtherSessions, startSession } from "@/lib/auth/sessions";
import { setPasswordSchema } from "@/lib/validation/auth";

/**
 * Set a password (accounts without one) or change it (needs the current one).
 * Every other device is signed out; this browser gets a fresh session.
 */
export const POST = handle(async (request: Request) => {
  const userId = await requireUserId();
  const prisma = db();
  if (await rateLimited(prisma, `password:${userId}:${clientIp(request)}`, 10, 15 * 60_000)) {
    return jsonError(429, "rate_limited", "Too many attempts. Wait 15 minutes and try again.");
  }
  await setPassword(prisma, userId, await parseJson(request, setPasswordSchema));
  const { token, sessionId } = await startSession(prisma, userId);
  await revokeOtherSessions(prisma, userId, sessionId);
  const res = new NextResponse(null, { status: 204 });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions);
  return res;
});
