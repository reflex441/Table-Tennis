import { NextResponse, connection } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle } from "@/lib/api";
import { searchPlayers } from "@/lib/tt/queries";

/** Stored players whose name fits ?q= (for looking up a game BetsAPI doesn't list). */
export const GET = handle(async (request: Request) => {
  await connection();
  await requireUserId();
  const q = new URL(request.url).searchParams.get("q") ?? "";
  return NextResponse.json({ players: await searchPlayers(db(), q.slice(0, 60)) });
});
