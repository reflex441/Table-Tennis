import { NextResponse, connection } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle } from "@/lib/api";
import { cachedUpcoming } from "@/lib/tt/upcoming-cache";

/** Upcoming TT Cup / TT Elite / Czech Liga Pro matches with their H2H summary (from the stored BetsAPI matches; at most 5 minutes old). */
export const GET = handle(async () => {
  await connection();
  await requireUserId();
  const { matches, status } = await cachedUpcoming(db());
  return NextResponse.json({ matches, status });
});
