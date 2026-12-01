import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle } from "@/lib/api";
import { createResetKey } from "@/lib/auth/password-reset";

/** Make a one-time password reset key for an account (owner only). */
export const POST = handle(async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const key = await createResetKey(db(), await requireUserId(), (await params).id);
  return NextResponse.json({ key }, { status: 201 });
});
