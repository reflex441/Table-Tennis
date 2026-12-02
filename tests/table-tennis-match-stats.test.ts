import { describe, expect, it } from "vitest";
import { nameKey, samePlayer, stored } from "@/lib/tt/match-stats";

describe("finding a stored match's players in BetsAPI", () => {
  it("reads the surname and initial of a stored name", () => {
    expect(stored("Slosarczyk P.")).toEqual({ surname: " slosarczyk ", initial: "p" });
    expect(stored("Van Der Berg J.")).toEqual({ surname: " van der berg ", initial: "j" });
    expect(stored("Kowalski-Nowak A.")).toEqual({ surname: " kowalski-nowak ", initial: "a" });
    expect(stored("Włoszek S.")).toEqual({ surname: " wloszek ", initial: "s" });
    expect(stored("Jan Kowalski")).toEqual({ surname: " kowalski ", initial: "j" });
    expect(nameKey("Žák, Tomáš")).toBe(" zak tomas ");
  });

  it("matches BetsAPI's full names either way round, by whole surname and initial", () => {
    expect(samePlayer("Slosarczyk P.", "Pawel Slosarczyk")).toBe(true);
    expect(samePlayer("Slosarczyk P.", "Slosarczyk Pawel")).toBe(true);
    expect(samePlayer("Wloszek S.", "Szymon Włoszek")).toBe(true);
    expect(samePlayer("Slosarczyk P.", "Kamil Slosarczyk")).toBe(false); // another initial
    expect(samePlayer("Rus M.", "Maksymilian Rusek")).toBe(false); // not the whole surname
    expect(samePlayer("Rus M.", "Maksymilian Rus")).toBe(true);
  });
});
