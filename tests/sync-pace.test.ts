import { describe, expect, it } from "vitest";
import { FAST_NEEDS_LEFT, LOCAL_PACE, ONLINE_PACE, basePace, paceFor } from "@/lib/tt/sync";

describe("BetsAPI sync pace", () => {
  it("is slow online (Vercel's server time) and fast on your own computer; TT_SYNC_PACE overrides it", () => {
    expect(basePace({ VERCEL: "1" })).toBe(ONLINE_PACE);
    expect(basePace({})).toBe(LOCAL_PACE);
    expect(basePace({ VERCEL: "1", TT_SYNC_PACE: "local" })).toBe(LOCAL_PACE);
    expect(basePace({ TT_SYNC_PACE: " Online " })).toBe(ONLINE_PACE);
    expect(LOCAL_PACE).toMatchObject({ upcomingMs: 120_000, todayMs: 120_000, resultsMs: 1_800_000, listMs: 60_000 });
  });

  it("slows the local pace down while a recent reading says few requests are left", () => {
    const now = new Date("2026-12-15T10:00:00Z");
    const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    expect(paceFor(LOCAL_PACE, { left: FAST_NEEDS_LEFT - 1, at: ago(1) }, now).name).toBe("saving");
    expect(paceFor(LOCAL_PACE, { left: FAST_NEEDS_LEFT, at: ago(1) }, now).name).toBe("local");
    expect(paceFor(LOCAL_PACE, { left: 10, at: ago(16) }, now).name).toBe("local");
    expect(paceFor(LOCAL_PACE, null, now).name).toBe("local");
    expect(paceFor(ONLINE_PACE, { left: 10, at: ago(1) }, now)).toBe(ONLINE_PACE);
  });
});
