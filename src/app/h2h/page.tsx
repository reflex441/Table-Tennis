import { connection } from "next/server";
import { requirePageUser } from "@/lib/auth/current";
import { db } from "@/lib/db";
import type { TtMatch } from "@/lib/tt/queries";
import type { SyncStatus } from "@/lib/tt/sync";
import { cachedUpcoming } from "@/lib/tt/upcoming-cache";
import { H2HPage } from "@/components/tt/H2HPage";

export const metadata = { title: "Matchups - TT Alarms" };

export default async function Page() {
  await connection();
  await requirePageUser("/h2h");
  let matches: TtMatch[] = [];
  let status: SyncStatus | null = null;
  try {
    ({ matches, status } = await cachedUpcoming(db()));
  } catch (err) {
    console.error("Failed to load table tennis matches", err);
  }
  return <H2HPage initial={matches} initialStatus={status} />;
}
