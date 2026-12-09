/**
 * The Matchups list and the BetsAPI sync are off unless MATCHUPS=on.
 * The list reads two years of meetings for every upcoming match, which used
 * up most of Supabase's free 5 GB of monthly egress (and much of Vercel's free
 * CPU). Turn it back on once the database runs next to the app (no egress).
 * Single lookups (one pair's H2H for a match sheet, a bet or an alarm) stay on: they're small.
 */
export function matchupsEnabled(): boolean {
  return process.env.MATCHUPS?.trim().toLowerCase() === "on";
}
