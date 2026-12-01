import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { handle, jsonError, parseJson } from "@/lib/api";
import { toPublicUser } from "@/lib/auth/accounts";
import { resetPasswordWithKey } from "@/lib/auth/password-reset";
import { clientIp, rateLimited } from "@/lib/auth/rate-limit";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { startSession } from "@/lib/auth/sessions";
import { setPasswordSchema } from "@/lib/validation/auth";

const schema = z.object({ code: z.string().trim().min(1, "Enter your reset key").max(40), password: setPasswordSchema.shape.password });

/** Set a new password with a reset key from the owner, and sign in. */
export const POST = handle(async (request: Request) => {
  const prisma = db();
  if (await rateLimited(prisma, `reset:${clientIp(request)}`, 10, 15 * 60_000)) {
    return jsonError(429, "rate_limited", "Too many attempts. Wait 15 minutes and try again.");
  }
  const { code, password } = await parseJson(request, schema);
  const user = await resetPasswordWithKey(prisma, code, password);
  const { token } = await startSession(prisma, user.id);
  const res = NextResponse.json({ user: toPublicUser(user) });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions);
  return res;
});
