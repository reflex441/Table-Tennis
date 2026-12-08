/**
 * Colours of the Matchups numbers, read off the reference screenshots:
 * - O/U record: green at 60%+, red under 40%, grey in between.
 * - H2H count: always gold-tan; first set over 18.5: tan at 50%+.
 * - Split: yellow at 33%+. Sets past 11: yellow when 20%+ of sets.
 * - 5 sets: yellow at 35%+, green at 50%+. Sweep: yellow at 45%+, green at 60%+.
 * Anything else is plain.
 */

export type Tone = "good" | "bad" | "even" | "note" | "tan" | "plain";

export const TONE_CLASS: Record<Tone, string> = {
  good: "text-over",
  bad: "text-under",
  even: "text-muted",
  note: "text-yellow-500",
  tan: "text-[#cfae62]",
  plain: "text-text",
};

const at = (pct: number | null, min: number) => pct !== null && pct >= min;

export const ouTone = (pct: number | null): Tone => (pct === null ? "plain" : pct >= 60 ? "good" : pct < 40 ? "bad" : "even");
export const h2hTone = (meetings: number): Tone => (meetings > 0 ? "tan" : "plain");
export const firstSetTone = (pct: number | null): Tone => (at(pct, 50) ? "tan" : "plain");
export const splitTone = (pct: number | null): Tone => (at(pct, 33) ? "note" : "plain");
/** By the share of sets past 11 (0.9 · 21% is yellow, 0.8 · 19% isn't). */
export const overtimeTone = (setsPct: number | null): Tone => (at(setsPct, 20) ? "note" : "plain");
export const fiveSetTone = (pct: number | null): Tone => (at(pct, 50) ? "good" : at(pct, 35) ? "note" : "plain");
export const sweepTone = (pct: number | null): Tone => (at(pct, 60) ? "good" : at(pct, 45) ? "note" : "plain");
