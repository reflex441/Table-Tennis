import { describe, expect, it } from "vitest";
import { UPCOMING_CACHE_MS, cached, type Slot } from "@/lib/tt/upcoming-cache";

describe("Matchups list cache", () => {
  it("works the list out once per 5 minutes", async () => {
    const slot: Slot<number> = {};
    let loads = 0;
    const load = async () => ++loads;
    expect(await cached(slot, load, 0)).toBe(1);
    expect(await cached(slot, load, UPCOMING_CACHE_MS - 1)).toBe(1);
    expect(await cached(slot, load, UPCOMING_CACHE_MS)).toBe(2);
    expect(loads).toBe(2);
  });

  it("calls that arrive while it's being worked out share that one", async () => {
    const slot: Slot<string> = {};
    let loads = 0;
    let finish: (v: string) => void = () => {};
    const load = () => {
      loads++;
      return new Promise<string>((resolve) => (finish = resolve));
    };
    const a = cached(slot, load, 0);
    const b = cached(slot, load, 10);
    finish("list");
    expect(await Promise.all([a, b])).toEqual(["list", "list"]);
    expect(loads).toBe(1);
  });

  it("doesn't keep a failure: the next call tries again", async () => {
    const slot: Slot<string> = {};
    await expect(cached(slot, () => Promise.reject(new Error("db down")), 0)).rejects.toThrow("db down");
    expect(await cached(slot, async () => "list", 1)).toBe("list");
  });
});
