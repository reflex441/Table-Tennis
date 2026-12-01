import { NextResponse, connection } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle } from "@/lib/api";
import { listUpcoming } from "@/lib/tt/queries";
import { syncStatus } from "@/lib/tt/sync";

/** Upcoming TT Cup / TT Elite / Czech Liga Pro matches with their H2H summary (from the stored BetsAPI matches). */
export const GET = handle(async () => {
  await connection();
  await requireUserId();
  const prisma = db();
  const [matches, status] = await Promise.all([listUpcoming(prisma), syncStatus(prisma)]);
  return NextResponse.json({ matches, status });
});
