import type { PrismaClient } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { round2 } from "@/lib/bets/profit";
import { avatarUrl } from "@/lib/auth/accounts";
import { getTailedAccount } from "@/lib/tailing";

export interface LeaderboardRow {
  userId: string;
  name: string;
  avatarUrl: string | null;
  /** This is the account everyone tails (its name opens the Tailing page; others open /users/[id]). */
  tailable: boolean;
  /** Settled bets with a known profit (won / lost / void). */
  bets: number;
  won: number;
  lost: number;
  winRate: number | null;
  staked: number;
  /** Units. */
  profit: number;
  /** Profit / staked × 100. */
  roi: number | null;
}

export interface Leaderboard {
  byProfit: (LeaderboardRow & { rank: number })[];
  byRoi: (LeaderboardRow & { rank: number })[];
  /** The signed-in user's own numbers, ranked or not. */
  me: (LeaderboardRow & { rankProfit: number | null; rankRoi: number | null; hidden: boolean }) | null;
}

type RawRow = { userId: string; name: string; avatarUpdatedAt: Date | null; bets: number; won: number; lost: number; staked: number | null; profit: number | null; visible: boolean };

function toRow(r: RawRow): LeaderboardRow {
  const staked = round2(Number(r.staked ?? 0));
  const profit = round2(Number(r.profit ?? 0));
  const decided = r.won + r.lost;
  return {
    userId: r.userId,
    name: r.name,
    avatarUrl: avatarUrl({ id: r.userId, avatarUpdatedAt: r.avatarUpdatedAt }),
    tailable: false,
    bets: r.bets,
    won: r.won,
    lost: r.lost,
    winRate: decided ? round2((r.won / decided) * 100) : null,
    staked,
    profit,
    roi: staked ? round2((profit / staked) * 100) : null,
  };
}

/**
 * Rank accounts by units profited and by ROI: everyone with a settled bet, no
 * minimum. Only settled bets count, and accounts that turned off "Show me on
 * the leaderboard" are left out.
 */
export async function getLeaderboard(
  prisma: PrismaClient,
  opts: { currentUserId: string; playType?: "BOT" | "PERSONAL"; limit?: number },
): Promise<Leaderboard> {
  // The settled bets to count. "All" counts whole bets; Bot / Personal count each pick of a
  // split bet on its own (a bot UNDER + a personal SWEEP is one of each), like the Profit page,
  // and leave out Reflex Pong plays (a section of their own).
  const source = opts.playType
    ? Prisma.sql`
        SELECT m."userId", b."result", b."stake", b."profit", m."playType"
          FROM "Bet" b JOIN "Match" m ON m."id" = b."matchId"
         WHERE NOT EXISTS (SELECT 1 FROM "BetLeg" l WHERE l."betId" = b."id") AND NOT m."reflexPong"
        UNION ALL
        SELECT m."userId", l."result", l."stake", l."profit", COALESCE(l."playType", m."playType")
          FROM "BetLeg" l JOIN "Bet" b ON b."id" = l."betId" JOIN "Match" m ON m."id" = b."matchId"
         WHERE NOT m."reflexPong"`
    : Prisma.sql`SELECT m."userId", b."result", b."stake", b."profit", m."playType" FROM "Bet" b JOIN "Match" m ON m."id" = b."matchId"`;
  const typeFilter = opts.playType ? Prisma.sql`AND p."playType" = ${opts.playType}::"PlayType"` : Prisma.empty;
  const raw = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT u."id" AS "userId",
           u."name" AS "name",
           u."avatarUpdatedAt" AS "avatarUpdatedAt",
           COUNT(*)::int AS "bets",
           COUNT(*) FILTER (WHERE p."result" = 'WON')::int AS "won",
           COUNT(*) FILTER (WHERE p."result" = 'LOST')::int AS "lost",
           SUM(CASE WHEN p."result" <> 'VOID' THEN p."stake" ELSE 0 END)::float8 AS "staked",
           SUM(p."profit")::float8 AS "profit",
           COALESCE(BOOL_AND(s."showOnLeaderboard"), true) AS "visible"
      FROM (${source}) p
      JOIN "User" u ON u."id" = p."userId"
      LEFT JOIN "Settings" s ON s."userId" = u."id"
     WHERE p."result" <> 'PENDING' AND p."profit" IS NOT NULL ${typeFilter}
     GROUP BY u."id", u."name", u."avatarUpdatedAt"`);

  const tailed = await getTailedAccount(prisma);
  const rows = raw.map((r) => ({ ...toRow(r), tailable: r.userId === tailed?.id, visible: r.visible }));
  const visible = rows.filter((r) => r.visible);
  const limit = opts.limit ?? 50;
  const strip = ({ visible, ...r }: (typeof rows)[number]) => (void visible, r);

  const byProfit = [...visible].sort((a, b) => b.profit - a.profit || b.bets - a.bets).map((r, i) => ({ ...strip(r), rank: i + 1 }));
  const byRoi = [...visible]
    .filter((r) => r.roi !== null)
    .sort((a, b) => b.roi! - a.roi! || b.bets - a.bets)
    .map((r, i) => ({ ...strip(r), rank: i + 1 }));

  const mine = rows.find((r) => r.userId === opts.currentUserId);
  const me = mine
    ? {
        ...strip(mine),
        hidden: !mine.visible,
        rankProfit: byProfit.find((r) => r.userId === mine.userId)?.rank ?? null,
        rankRoi: byRoi.find((r) => r.userId === mine.userId)?.rank ?? null,
      }
    : null;
  return { byProfit: byProfit.slice(0, limit), byRoi: byRoi.slice(0, limit), me };
}
