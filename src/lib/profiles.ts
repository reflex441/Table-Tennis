import type { PrismaClient } from "@/generated/prisma/client";
import { avatarUrl } from "@/lib/auth/accounts";
import { listBetRows, type BetRowWithMatch } from "@/lib/bets/queries";
import { summarize, type ProfitSummary } from "@/lib/bets/profit";
import { isOwner } from "@/lib/auth/invites";

export interface PublicProfile {
  account: { id: string; name: string; avatarUrl: string | null; summary: ProfitSummary };
  bets: BetRowWithMatch[];
}

/**
 * Someone's profit page (their bets), read-only. Only the owner (the account
 * everyone tails) can open other accounts' pages, any account's, hidden from the
 * leaderboard or not; for anyone else it's null. Emails, screenshots and
 * settings are never included.
 */
export async function getPublicProfile(prisma: PrismaClient, viewerId: string, targetId: string): Promise<PublicProfile | null> {
  if (!(await isOwner(prisma, viewerId))) return null;
  const user = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true, name: true, avatarUpdatedAt: true } });
  if (!user) return null;
  const bets = await listBetRows(prisma, user.id);
  return { account: { id: user.id, name: user.name, avatarUrl: avatarUrl(user), summary: summarize(bets) }, bets };
}
