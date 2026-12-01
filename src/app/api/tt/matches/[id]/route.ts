import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle, jsonError } from "@/lib/api";
import { getMatchDetail } from "@/lib/tt/queries";

/** One match with every past meeting of its two players (the H2H sheet). No BetsAPI request is made. */
export const GET = handle(async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  await requireUserId();
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError(400, "invalid_id", "Invalid match.");
  const detail = await getMatchDetail(db(), id);
  if (!detail) return jsonError(404, "not_found", "Match not found.");
  return NextResponse.json(detail);
});
