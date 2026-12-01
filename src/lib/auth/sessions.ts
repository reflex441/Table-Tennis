import type { PrismaClient } from "@/generated/prisma/client";
import { SESSION_MAX_AGE_S, createSessionToken, getSessionSecret, verifySessionToken } from "./session";
import { publicUserSelect, type PublicUserSource } from "./accounts";

/**
 * Signed-in browsers, stored so they can be ended: signing out deletes the
 * browser's session, and changing the password (or "Sign out other devices")
 * deletes the others. Old cookies from before sessions were stored are
 * checked against User.sessionsRevokedAt instead.
 */

/** Start a session for a user; returns the cookie value. */
export async function startSession(prisma: PrismaClient, userId: string, now = new Date()): Promise<{ token: string; sessionId: string }> {
  const session = await prisma.session.create({ data: { userId, expiresAt: new Date(now.getTime() + SESSION_MAX_AGE_S * 1000) }, select: { id: true } });
  return { token: createSessionToken(session.id, await getSessionSecret(prisma), now.getTime()), sessionId: session.id };
}

/** The user a cookie belongs to (and its session id; null for an old cookie), or null if it's not valid any more. */
export async function resolveSession(
  prisma: PrismaClient,
  token: string | undefined,
  now = new Date(),
): Promise<{ user: PublicUserSource; sessionId: string | null } | null> {
  const claim = verifySessionToken(token, await getSessionSecret(prisma), now.getTime());
  if (!claim) return null;
  if (claim.kind === "session") {
    const session = await prisma.session.findUnique({ where: { id: claim.sessionId }, select: { expiresAt: true, user: { select: publicUserSelect } } });
    if (!session || session.expiresAt.getTime() <= now.getTime()) return null;
    return { user: session.user, sessionId: claim.sessionId };
  }
  const user = await prisma.user.findUnique({ where: { id: claim.userId }, select: { ...publicUserSelect, sessionsRevokedAt: true } });
  if (!user || (user.sessionsRevokedAt && claim.issuedAt <= user.sessionsRevokedAt.getTime())) return null;
  const { sessionsRevokedAt: _revoked, ...rest } = user;
  void _revoked;
  return { user: rest, sessionId: null };
}

/** Sign this cookie out: its session can't be used again. */
export async function endSession(prisma: PrismaClient, token: string | undefined): Promise<void> {
  const claim = verifySessionToken(token, await getSessionSecret(prisma));
  if (claim?.kind === "session") await prisma.session.deleteMany({ where: { id: claim.sessionId } });
}

/**
 * End every session of the account except `keepSessionId` (null: all of
 * them), old cookies included. Returns how many stored sessions were ended.
 */
export async function revokeOtherSessions(prisma: PrismaClient, userId: string, keepSessionId: string | null, now = new Date()): Promise<number> {
  const [deleted] = await prisma.$transaction([
    prisma.session.deleteMany({ where: { userId, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) } }),
    prisma.user.update({ where: { id: userId }, data: { sessionsRevokedAt: now } }),
  ]);
  return deleted.count;
}

/** Expired sessions, used or expired reset keys and old rate-limit counters. */
export async function deleteExpiredAuthRows(prisma: PrismaClient, now = new Date()): Promise<void> {
  const dayAgo = new Date(now.getTime() - 24 * 3_600_000);
  await prisma.$transaction([
    prisma.session.deleteMany({ where: { expiresAt: { lte: now } } }),
    prisma.passwordResetKey.deleteMany({ where: { OR: [{ expiresAt: { lte: dayAgo } }, { usedAt: { lte: dayAgo } }] } }),
    prisma.rateLimit.deleteMany({ where: { windowStart: { lte: dayAgo } } }),
  ]);
}

const state = globalThis as unknown as { __ttLastAuthCleanup?: number };

/** At most once an hour per server instance (called from the alarm checker). */
export async function deleteExpiredAuthRowsIfDue(prisma: PrismaClient, now = new Date()): Promise<void> {
  if (now.getTime() - (state.__ttLastAuthCleanup ?? 0) < 60 * 60_000) return;
  state.__ttLastAuthCleanup = now.getTime();
  try {
    await deleteExpiredAuthRows(prisma, now);
  } catch (err) {
    console.error("[auth] cleanup failed", err);
  }
}
