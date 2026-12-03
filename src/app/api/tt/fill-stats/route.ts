import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle, parseJson } from "@/lib/api";
import { fillMissingStats } from "@/lib/tt/fill-stats";

const bodySchema = z.object({ after: z.string().min(1).max(64).nullish() });

/** One batch of "fill missing stats": the browser calls again with `next` until it's null. */
export const POST = handle(async (request: Request) => {
  const userId = await requireUserId();
  const { after } = await parseJson(request, bodySchema);
  return NextResponse.json(await fillMissingStats(db(), userId, after ?? null));
});
