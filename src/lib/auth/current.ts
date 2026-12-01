import { cache } from "react";
import { cookies } from "next/headers";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { ServiceError } from "@/lib/alarms/service-error";
import { SESSION_COOKIE } from "./session";
import { resolveSession } from "./sessions";
import { toPublicUser, type PublicUser } from "./accounts";
import { recordVisit } from "./last-seen";

/**
 * The signed-in user and this browser's session (null for a cookie from
 * before sessions were stored), verified against the database, or null.
 * Looked up once per request; also notes the visit.
 */
export const getCurrentSession = cache(async (): Promise<{ user: PublicUser; sessionId: string | null } | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const prisma = db();
  const found = await resolveSession(prisma, token);
  if (!found) return null;
  // Last visit (owner's Settings → Accounts), saved after the response.
  const visit = () => recordVisit(prisma, found.user.id).catch((err) => console.error("[last seen]", err));
  try {
    after(visit);
  } catch {
    void visit();
  }
  return { user: toPublicUser(found.user), sessionId: found.sessionId };
});

/** The signed-in user (verified against the database), or null. */
export async function getCurrentUser(): Promise<PublicUser | null> {
  return (await getCurrentSession())?.user ?? null;
}

/** For API routes: the signed-in user's id, or a 401 error. */
export async function requireUserId(): Promise<string> {
  const user = await getCurrentUser();
  if (!user) throw new ServiceError("Sign in required.", 401, "unauthorized");
  return user.id;
}

/** For pages: the signed-in user, or a redirect to the sign-in page. */
export async function requirePageUser(next = "/"): Promise<PublicUser> {
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return user;
}
