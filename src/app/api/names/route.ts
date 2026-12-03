import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle, parseJson } from "@/lib/api";
import { applyNameFixes, checkNames } from "@/lib/matching/name-check";

/** Player names in your matches that fit no BetsAPI player, with suggested fixes. */
export const GET = handle(async () => {
  await connection();
  return NextResponse.json(await checkNames(db(), await requireUserId()));
});

const fixSchema = z.object({
  fixes: z
    .array(z.object({ from: z.string().trim().min(1).max(80), to: z.string().trim().min(2, "Enter the right name").max(80) }))
    .min(1, "Choose a name to fix")
    .max(200),
});

/** Rename the chosen players in all your matches. */
export const POST = handle(async (request: Request) => {
  const userId = await requireUserId();
  const { fixes } = await parseJson(request, fixSchema);
  return NextResponse.json(await applyNameFixes(db(), userId, fixes));
});
