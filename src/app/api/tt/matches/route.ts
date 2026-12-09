import { NextResponse, connection } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle } from "@/lib/api";
import { cachedUpcoming } from "@/lib/tt/upcoming-cache";
import { matchupsEnabled } from "@/lib/tt/switch";

/** Upcoming TT Cup / TT Elite / Czech Liga Pro matches with their H2H summary (from the stored BetsAPI matches; at most 5 minutes old). */
export const GET = handle(async () => {
  await connection();
  await requireUserId();
  // Off: nothing is read from the database.
  if (!matchupsEnabled()) return NextResponse.json({ matches: [], status: null, off: true });
  const { matches, status } = await cachedUpcoming(db());
  return NextResponse.json({ matches, status });
});
