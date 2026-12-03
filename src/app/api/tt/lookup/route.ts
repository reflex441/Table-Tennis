import { NextResponse, connection } from "next/server";
import { db } from "@/lib/db";
import { requireUserId } from "@/lib/auth/current";
import { handle, jsonError } from "@/lib/api";
import { lookupPair } from "@/lib/tt/queries";
import { COMPETITIONS } from "@/lib/leagues";

/** Two players' H2H as a game at ?time= in ?league= (a match BetsAPI doesn't list): the same data as a listed match's sheet. */
export const GET = handle(async (request: Request) => {
  await connection();
  await requireUserId();
  const p = new URL(request.url).searchParams;
  const home = Number(p.get("home"));
  const away = Number(p.get("away"));
  const time = new Date(p.get("time") ?? "");
  const league = p.get("league");
  if (!Number.isSafeInteger(home) || home <= 0 || !Number.isSafeInteger(away) || away <= 0) return jsonError(400, "invalid", "Pick both players.");
  if (Number.isNaN(time.getTime())) return jsonError(400, "invalid", "Set the start time.");
  if (league && !(COMPETITIONS as readonly string[]).includes(league)) return jsonError(400, "invalid", "Unknown league.");
  const detail = await lookupPair(db(), home, away, time, league || null);
  if (!detail) return jsonError(404, "not_found", "Couldn't find both players.");
  return NextResponse.json(detail);
});
