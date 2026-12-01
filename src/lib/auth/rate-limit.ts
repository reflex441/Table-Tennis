import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";

/**
 * Limits on sign-in, sign-up, password and access-code attempts. Counted in
 * the database, so every server instance shares them (on Vercel each request
 * can land on a different instance, which made an in-memory count useless).
 * Keys are hashed: no emails or IP addresses are stored.
 */

/**
 * Counts an attempt for `key` and says whether it is over `limit` in the
 * current window of `windowMs` (a fixed window that starts with its first
 * attempt). One statement, so attempts racing on several servers are all
 * counted. If the database can't be reached, a per-server count is used.
 */
export async function rateLimited(prisma: PrismaClient, key: string, limit: number, windowMs: number, now = new Date()): Promise<boolean> {
  const hashed = createHash("sha256").update(key).digest("base64url");
  const expired = new Date(now.getTime() - windowMs);
  try {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "RateLimit" ("key", "windowStart", "count") VALUES (${hashed}, ${now}, 1)
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "RateLimit"."windowStart" <= ${expired} THEN 1 ELSE "RateLimit"."count" + 1 END,
        "windowStart" = CASE WHEN "RateLimit"."windowStart" <= ${expired} THEN ${now} ELSE "RateLimit"."windowStart" END
      RETURNING "count"`;
    return Number(rows[0]?.count ?? 0) > limit;
  } catch (err) {
    console.error("[rate limit] database count failed, counting on this server only", err);
    return rateLimitedInMemory(key, limit, windowMs, now.getTime());
  }
}

/** Per-server fallback (a sliding window). */
const hits = new Map<string, number[]>();

export function rateLimitedInMemory(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  }
  return recent.length > limit;
}

export function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "local";
}
