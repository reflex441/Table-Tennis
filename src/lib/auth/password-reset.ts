import type { PrismaClient, User } from "@/generated/prisma/client";
import { ServiceError } from "@/lib/alarms/service-error";
import { isOwner } from "./invites";
import { newInviteCode, normalizeInviteCode } from "./invite-code";
import { hashPassword } from "./password";

/**
 * Password reset keys: the owner makes a one-time key for one named account
 * (Settings → Accounts), and whoever has it can set that account's password
 * on the /reset page. For forgotten passwords, and accounts that have none.
 * Setting the password signs the account out everywhere else.
 */

const PREFIX = "PR";
export const RESET_KEY_DAYS = 7;

export interface ResetKeyDTO {
  code: string;
  expiresAt: string;
}

/** A new key for `accountId` (owner only); the account's earlier unused keys stop working. */
export async function createResetKey(prisma: PrismaClient, ownerId: string, accountId: string, now = new Date()): Promise<ResetKeyDTO> {
  if (!(await isOwner(prisma, ownerId))) throw new ServiceError("Only the owner can make password reset keys.", 403, "forbidden");
  if (accountId === ownerId) throw new ServiceError("Change your own password in Settings → Account.", 400, "self");
  const account = await prisma.user.findUnique({ where: { id: accountId }, select: { id: true } });
  if (!account) throw new ServiceError("Account not found.", 404, "not_found");
  const expiresAt = new Date(now.getTime() + RESET_KEY_DAYS * 86_400_000);
  const [, key] = await prisma.$transaction([
    prisma.passwordResetKey.deleteMany({ where: { userId: accountId, usedAt: null } }),
    prisma.passwordResetKey.create({ data: { code: newInviteCode(PREFIX), userId: accountId, expiresAt } }),
  ]);
  return { code: key.code, expiresAt: key.expiresAt.toISOString() };
}

/**
 * Set a new password with a reset key. The key is used up in the same step
 * (so it works once, even when two people try at the same moment), and every
 * other sign-in of the account is ended.
 */
export async function resetPasswordWithKey(prisma: PrismaClient, codeText: string, password: string, now = new Date()): Promise<User> {
  const code = normalizeInviteCode(codeText, PREFIX);
  const passwordHash = await hashPassword(password);
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.passwordResetKey.updateMany({ where: { code, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (claimed.count !== 1) throw new ServiceError("That reset key isn't valid, has expired or has already been used. Ask the owner for a new one.", 403, "reset_invalid");
    const { userId } = await tx.passwordResetKey.findUniqueOrThrow({ where: { code }, select: { userId: true } });
    await tx.session.deleteMany({ where: { userId } });
    return tx.user.update({ where: { id: userId }, data: { passwordHash, sessionsRevokedAt: now, lastLoginAt: now } });
  });
}
