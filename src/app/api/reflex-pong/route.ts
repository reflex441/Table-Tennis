import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle, parseJson } from "@/lib/api";
import { listReflexPong, sortReflexPong } from "@/lib/bets/reflex-sort";

/** Your plays that still have the old Reflex Pong label. */
export const GET = handle(async () => {
  await connection();
  return NextResponse.json({ rows: await listReflexPong(db(), await requireUserId()) });
});

const sortSchema = z.object({
  choices: z
    .array(z.object({ matchId: z.string().min(1).max(40), leg: z.number().int().min(0).max(2).nullable(), playType: z.enum(["BOT", "PERSONAL"]) }))
    .min(1, "Nothing to sort")
    .max(2000),
});

/** Sort them into Bot or Personal. */
export const POST = handle(async (request: Request) => {
  const userId = await requireUserId();
  const { choices } = await parseJson(request, sortSchema);
  return NextResponse.json(await sortReflexPong(db(), userId, choices));
});
