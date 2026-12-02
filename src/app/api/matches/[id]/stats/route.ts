import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle } from "@/lib/api";
import { fillStatsFromH2H, toMatchDTO } from "@/lib/alarms/service";

type Ctx = { params: Promise<{ id: string }> };

/** Fill the match's O/U stats from its players' H2H. */
export const POST = handle(async (_request: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  const match = await fillStatsFromH2H(db(), await requireUserId(), id);
  return NextResponse.json({ match: toMatchDTO(match) });
});
