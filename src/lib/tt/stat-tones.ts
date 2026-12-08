/**
 * Colours of the Matchups numbers. The O/U record: green at 60%+, red at 45% or
 * less, grey in between (no clear lean). The others are plain unless they stand
 * out: a small sample (under 5 meetings) and the signs of a long match (splits,
 * first sets over 18.5, sets past 11, 5-setters) in gold, a high sweep rate in green.
 */

export type Tone = "good" | "bad" | "even" | "note" | "plain";

export const TONE_CLASS: Record<Tone, string> = {
  good: "text-over",
  bad: "text-under",
  even: "text-muted",
  note: "text-yellow-400",
  plain: "text-text",
};

export const ouTone = (pct: number | null): Tone => (pct === null ? "plain" : pct >= 60 ? "good" : pct <= 45 ? "bad" : "even");
export const h2hTone = (meetings: number): Tone => (meetings > 0 && meetings < 5 ? "note" : "plain");
export const sweepTone = (pct: number | null): Tone => (pct !== null && pct >= 40 ? "good" : "plain");
export const splitTone = (pct: number | null): Tone => (pct !== null && pct >= 33 ? "note" : "plain");
export const firstSetTone = (pct: number | null): Tone => (pct !== null && pct >= 50 ? "note" : "plain");
export const overtimeTone = (perMatch: number | null): Tone => (perMatch !== null && perMatch >= 0.8 ? "note" : "plain");
export const fiveSetTone = (pct: number | null): Tone => (pct !== null && pct >= 40 ? "note" : "plain");
