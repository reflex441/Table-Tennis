import type { EspnPlayerLine } from "./espn";

/** Player prop stats and how to read them from a box score. Client-safe. */

export const STAT_CODES = ["PTS", "REB", "AST", "3PM", "STL", "BLK", "TO", "PRA", "PR", "PA", "RA", "SB"] as const;
type StatCode = (typeof STAT_CODES)[number];

export const STAT_LABEL: Record<StatCode, string> = {
  PTS: "points",
  REB: "rebounds",
  AST: "assists",
  "3PM": "threes",
  STL: "steals",
  BLK: "blocks",
  TO: "turnovers",
  PRA: "pts+reb+ast",
  PR: "pts+reb",
  PA: "pts+ast",
  RA: "reb+ast",
  SB: "steals+blocks",
};

/** Tipsters' one-letter shorthand: P = points, R = rebounds, A = assists ("P+R+A" = PRA). */
const LETTER_CODE: Record<string, StatCode> = { p: "PTS", r: "REB", a: "AST", pr: "PR", pa: "PA", ra: "RA", pra: "PRA" };

/** "P" -> "PTS", "R" -> "REB", "A" -> "AST", "P+R+A" -> "PRA"; null when it isn't that shorthand. */
export function shorthandStat(text: string | null | undefined): StatCode | null {
  const t = (text ?? "").toLowerCase().replace(/\s+/g, "");
  if (!/^[pra](\+[pra])*$/.test(t)) return null;
  const letters = new Set(t.replace(/\+/g, ""));
  return LETTER_CODE[["p", "r", "a"].filter((l) => letters.has(l)).join("")] ?? null;
}

/**
 * Writes the shorthand out in a pick: "Scottie Barnes o24.5 P" -> "Scottie
 * Barnes o24.5 PTS", "O8.5 R" -> "O8.5 REB", "o5.5 1Q P" -> "o5.5 1Q PTS",
 * "o30.5 P+R+A" -> "o30.5 PRA". Only right after a number (so "P.J. Tucker"
 * and words stay as they are).
 */
export function expandStatShorthand(text: string): string {
  return text.replace(/(\d(?:\.\d+)?\+?(?:\s?(?:[1-4]q|[12]h))?)\s?([pra](?:\s?\+\s?[pra])*)(?![a-z.])/gi, (all, before: string, letters: string) => {
    const code = shorthandStat(letters);
    return code ? `${before} ${code}` : all;
  });
}

/** The stat field: "P" -> "PTS", "1Q P" -> "1Q PTS"; other stats as they are. */
export function expandStatField(stat: string | null): string | null {
  if (!stat) return stat;
  return stat.replace(/(^|\s)([pra](?:\s?\+\s?[pra])*)$/i, (all, sp: string, letters: string) => {
    const code = shorthandStat(letters);
    return code ? `${sp}${code}` : all;
  });
}

/** "3PM", "made threes", "Points + Rebounds + Assists", "P"... -> a stat code. */
export function statCode(text: string | null | undefined): StatCode | null {
  const short = shorthandStat(text);
  if (short) return short;
  const t = (text ?? "").toLowerCase().replace(/&/g, "+").replace(/\band\b/g, "+").replace(/\s+/g, "");
  if (!t) return null;
  const has = (...words: string[]) => words.some((w) => t.includes(w));
  const pts = has("pts", "point");
  const reb = has("reb", "board");
  const ast = has("ast", "assist");
  if (has("pra") || (pts && reb && ast)) return "PRA";
  if (has("stl+blk", "blk+stl", "stocks") || (has("steal") && has("block"))) return "SB";
  if (pts && reb) return "PR";
  if (pts && ast) return "PA";
  if (reb && ast) return "RA";
  if (has("3pm", "3pt", "threes", "three", "3-pointer", "3pointer", "3s", "3p")) return "3PM";
  if (pts) return "PTS";
  if (reb) return "REB";
  if (ast) return "AST";
  if (has("stl", "steal")) return "STL";
  if (has("blk", "block")) return "BLK";
  if (has("turnover") || /(^|[^a-z])to($|[^a-z])/.test(t)) return "TO";
  if (/^(pr)$/.test(t)) return "PR";
  if (/^(pa)$/.test(t)) return "PA";
  if (/^(ra)$/.test(t)) return "RA";
  return null;
}

export function statValue(code: StatCode, s: NonNullable<EspnPlayerLine["stats"]>): number {
  switch (code) {
    case "PTS":
      return s.pts;
    case "REB":
      return s.reb;
    case "AST":
      return s.ast;
    case "3PM":
      return s.threes;
    case "STL":
      return s.stl;
    case "BLK":
      return s.blk;
    case "TO":
      return s.to;
    case "PRA":
      return s.pts + s.reb + s.ast;
    case "PR":
      return s.pts + s.reb;
    case "PA":
      return s.pts + s.ast;
    case "RA":
      return s.reb + s.ast;
    case "SB":
      return s.stl + s.blk;
  }
}

