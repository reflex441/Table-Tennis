import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle, jsonError, parseJson } from "@/lib/api";
import { authenticate, normalizeEmail, toPublicUser } from "@/lib/auth/accounts";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { startSession } from "@/lib/auth/sessions";
import { clientIp, rateLimited } from "@/lib/auth/rate-limit";
import { loginSchema } from "@/lib/validation/auth";

/** Sign in with email + password. */
export const POST = handle(async (request: Request) => {
  const { email, password } = await parseJson(request, loginSchema);
  const prisma = db();
  const ip = clientIp(request);
  // Both are counted on every attempt (so guessing one email from many addresses is limited too).
  const [byIp, byEmail] = await Promise.all([
    rateLimited(prisma, `login:${ip}`, 30, 15 * 60_000),
    rateLimited(prisma, `login:${normalizeEmail(email)}`, 10, 15 * 60_000),
  ]);
  if (byIp || byEmail) return jsonError(429, "rate_limited", "Too many sign-in attempts. Wait 15 minutes and try again.");
  const user = await authenticate(prisma, email, password);
  if (!user) return jsonError(401, "invalid_credentials", "Wrong email or password. Forgotten it? Ask the owner for a password reset key.");
  const { token } = await startSession(prisma, user.id);
  const res = NextResponse.json({ user: toPublicUser(user) });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions);
  return res;
});
