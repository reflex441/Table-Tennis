import { DateTime } from "luxon";
import { isSelection, type Selection } from "@/lib/selection";
import { ExtractionFormatError } from "./normalize";
import { shortPlayerName } from "@/lib/matching/player-names";

/**
 * Reading bookmaker bet slips ("My Bets" / settled bets screenshots from
 * Ladbrokes, Sportsbet, ...) to add past bets to the Profit page.
 * "Win" = won, "No Return" = lost.
 */

export type SlipResult = "WON" | "LOST" | "VOID" | "PENDING";

export interface SlipBet {
  player1: string | null;
  player2: string | null;
  competition: string | null;
  /** The selection as shown, e.g. "Over 73.5" or "Dawid Kosmal (-2.5)". */
  selectionText: string | null;
  selection: Selection | null;
  pointsLine: number | null;
  odds: number | null;
  /** Stake in money, as shown on the slip (e.g. $20 -> 20). */
  stake: number | null;
  result: SlipResult;
  /** The result text as shown, e.g. "No Return". */
  resultText: string | null;
  dateText: string | null;
  timeText: string | null;
}

const str = (description: string) => ({ type: ["string", "null"], description });
const num = (description: string) => ({ type: ["number", "null"], description });

export const BET_SLIP_JSON_SCHEMA = {
  type: "object",
  properties: {
    bets: {
      type: "array",
      items: {
        type: "object",
        properties: {
          player1: str("First player's name as shown (e.g. 'Blazej Warpas' from 'Blazej Warpas vs Frantisek Krcil')."),
          player2: str("Second player's name."),
          competition: str("League / competition if shown (usually 'TT Elite Series', 'TT Cup' or 'Czech Liga Pro'). Null if not shown."),
          selectionText: str("The selection exactly as shown on the slip, e.g. 'Over 73.5', 'Under 74.5', 'Dawid Kosmal (-2.5)', 'Dawid Kosmal (+1.5)', 'Dawid Kosmal (-4.5)', 'Mateusz Sikon', 'Mateusz Sikon 3-0'."),
          marketText: str("The market name shown under the selection, e.g. 'Match Betting', 'Correct Score', 'Total Exact Sets', 'Line -2.5', 'Total', 'Handicap'. Null if not shown."),
          selection: {
            type: ["string", "null"],
            enum: ["OVER", "UNDER", "SET_OVER", "SET_UNDER", "SWEEP", "SET_SPREAD", "POINTS_SPREAD", "ML", null],
            description:
              "OVER for an Over bet on the match's total points (e.g. 'Over 73.5'), UNDER for an Under bet. SET_OVER / SET_UNDER for Over / Under the total points of one set (e.g. market '1st Set Total Points', 'Over 18.5'). SWEEP for a player at -2.5 sets (e.g. 'Dawid Kosmal (-2.5)' with 'Line 2.5': winning 3-0), or a 'Correct Score' of 3-0 (e.g. 'Mateusz Sikon 3-0'), or 'Total Exact Sets' 3 (the match over in 3 sets). SET_SPREAD for any other set handicap (e.g. '(-1.5)', '(+1.5)', '(+2.5)'). POINTS_SPREAD for a points handicap (e.g. '(-4.5)', '(+3.5)'). ML for 'Match Betting' / head to head (a player to win the match, e.g. 'Mateusz Sikon'). Null for other markets (e.g. other correct scores).",
          },
          pointsLine: num("The total points line, e.g. 'Over 73.5' -> 73.5 (for one set's total, that line: 'Over 18.5' -> 18.5). For a spread, the handicap with its sign, e.g. '(-4.5)' -> -4.5. Null for a SWEEP."),
          odds: num("Decimal odds of the bet, e.g. '@ 1.80' -> 1.8."),
          stake: num("Stake amount in money without the currency sign, e.g. 'Stake $20.00' -> 20."),
          resultText: str("The settlement shown on the slip exactly, e.g. 'Win', 'Won', 'No Return', 'Lost', 'Refund', 'Void'. Null if the bet is still open / pending."),
          dateText: str("Date shown for the bet or event, verbatim, e.g. 'Fri 2 Oct', '02/10/2026', 'Friday 2nd October 2026'."),
          timeText: str("Time shown for the bet or event, verbatim, e.g. '4:55 PM'."),
        },
        required: ["player1", "player2", "competition", "selectionText", "marketText", "selection", "pointsLine", "odds", "stake", "resultText", "dateText", "timeText"],
      },
    },
  },
  required: ["bets"],
} as const;

export const BET_SLIP_PROMPT = `You are reading a screenshot of bookmaker bet slips (e.g. Ladbrokes or Sportsbet "My Bets" / "Settled" / "Resulted" bets) for table tennis.
Return every bet visible in the screenshot, one entry per bet, in order.
- player1 / player2: the two players of the match ("A vs B").
- selectionText: the selection exactly as shown (e.g. "Over 73.5", "Dawid Kosmal (-2.5)", "Mateusz Sikon", "Mateusz Sikon 3-0"). marketText: the market name under it ("Match Betting", "Correct Score"...).
- selection: OVER for "Over 73.5", UNDER for "Under 73.5" (the match's total points). SET_OVER / SET_UNDER for Over / Under the points of one set (market like "1st Set Total Points" or "Set 2 - Total Points", selection "Over 18.5"). SWEEP for a player with a -2.5 set handicap, shown like "Dawid Kosmal (-2.5)" with "Line 2.5" (that player winning 3-0), or a "Correct Score" bet on 3-0 ("Mateusz Sikon 3-0"), or "Total Exact Sets" 3 (the match over in 3 sets). SET_SPREAD for any other set handicap ("(-1.5)", "(+1.5)", "(+2.5)"). POINTS_SPREAD for a points handicap ("(-4.5)", "(+3.5)"). ML for "Match Betting" / head to head: a player to win the match ("Mateusz Sikon"). Null for other markets (other correct scores...).
- pointsLine: the number after Over/Under; for a spread, the handicap with its sign (-4.5); null for a SWEEP or ML. odds: the decimal odds of the bet. stake: the amount staked, without the currency sign.
- resultText: copy the settlement exactly: "Win"/"Won" (and a return amount) means the bet won; "No Return" means it lost; "Refund"/"Void" means void. Null if the bet hasn't been settled yet.
- dateText / timeText: copy the date and time shown for the bet verbatim. Don't convert or guess.
Use null for anything you can't read. Don't invent bets.`;

/** "Win" / "No Return" / "Refund" -> result. */
export function slipResult(text: string | null | undefined): SlipResult {
  const t = (text ?? "").trim().toLowerCase();
  if (!t) return "PENDING";
  if (/no\s*return|\blost\b|\bloss\b|\blose\b/.test(t)) return "LOST";
  if (/refund|void|push|cancel|scratch/.test(t)) return "VOID";
  if (/\bwin\b|\bwon\b|\bwinner\b|\bpaid\b|collect/.test(t)) return "WON";
  return "PENDING";
}

function clean(v: unknown, max = 80): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t && t.length <= max && !/^(null|n\/a|none|-+)$/i.test(t) ? t : null;
}

function number(v: unknown, min: number, max: number): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 100) / 100 : null;
}

/** "Mariusz Koczyba" -> "Koczyba M.", like the rest of the app. */
const short = (name: string | null) => (name ? shortPlayerName(name) : null);

/**
 * A handicap selection ("Dawid Kosmal (-2.5)"): -2.5 sets is the sweep
 * (winning 3-0), other handicaps up to 2.5 are set spreads ("(+1.5)"), and
 * bigger ones points spreads ("(-4.5)"). Null for Over/Under and the rest.
 */
function handicapPick(text: string | null | undefined): { selection: Selection; line: number | null } | null {
  const t = (text ?? "").replace(/[\u2212\u2013]/g, "-");
  if (!t || /\b(over|under)\b/i.test(t)) return null;
  const m = t.match(/\(\s*([+-]?\s?\d+(?:\.\d+)?)\s*\)/) ?? t.match(/(?:^|\s)([+-]\s?\d+(?:\.\d+)?)(?!\S)/);
  if (!m) return null;
  const value = Number(m[1].replace(/\s/g, ""));
  if (!Number.isFinite(value) || value === 0) return null;
  if (value === -2.5) return { selection: "SWEEP", line: null };
  return { selection: Math.abs(value) <= 2.5 ? "SET_SPREAD" : "POINTS_SPREAD", line: value };
}

/**
 * From the market: "Correct Score" 3-0 (or 0-3) is the sweep, other correct
 * scores aren't a pick; "Total Exact Sets" 3 is the sweep too; one set's
 * total points ("1st Set Total Points", "Over 18.5") is a set over / under;
 * "Match Betting" / head to head is the ML. Undefined
 * when the market says nothing (Gemini's pick or the handicap decide).
 */
function marketPick(market: string | null, selectionText: string | null): Selection | null | undefined {
  const score = (selectionText ?? "").match(/(?:^|\s)(\d)\s*[-:]\s*(\d)(?:\s|$)/);
  if (/correct\s*score/i.test(market ?? "") || (score && !/\(/.test(selectionText ?? ""))) {
    if (!score) return null;
    const sets = [Number(score[1]), Number(score[2])].sort().join("-");
    return sets === "0-3" ? "SWEEP" : null;
  }
  // "Total Exact Sets" 3 (or Under 3.5 sets): the match is over in 3 sets, a sweep. Other set totals aren't a pick.
  if (/\bsets\b/i.test(market ?? "") && /\b(exact|total|number)\b/i.test(market ?? "")) {
    const t = (selectionText ?? "").trim();
    return /^3(\s*sets?)?$/i.test(t) || /^under\s*3\.5\b/i.test(t) ? "SWEEP" : null;
  }
  // One set's total points ("1st Set Total Points" / "Set 2 - Total Points", "Over 18.5"): a set over / under.
  const text = `${market ?? ""} ${selectionText ?? ""}`;
  const oneSet = /\b(set\s*\d|(\d(st|nd|rd|th)?|first|second|third|fourth|fifth)\s*set)\b/i.test(text) || (/\bset\b/i.test(market ?? "") && /\b(total|points)\b/i.test(market ?? ""));
  const side = (selectionText ?? "").match(/\b(over|under)\b/i);
  if (oneSet && side) return side[1].toLowerCase() === "over" ? "SET_OVER" : "SET_UNDER";
  if (/match\s*betting|head\s*to\s*head|\bh2h\b|match\s*winner|to\s*win|money\s*line|\bml\b/i.test(market ?? "")) return "ML";
  return undefined;
}

/** The line of an Over / Under from its text ("Over 18.5" -> 18.5). */
function overUnderLine(text: string | null): number | null {
  const m = (text ?? "").match(/\b(?:over|under)\s*(\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) : null;
}

export function normalizeBetSlips(raw: unknown): SlipBet[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { bets?: unknown }).bets)) {
    throw new ExtractionFormatError("Gemini's reply has no list of bets.");
  }
  return ((raw as { bets: unknown[] }).bets ?? [])
    .slice(0, 50)
    .filter((b): b is Record<string, unknown> => Boolean(b) && typeof b === "object")
    .map((b): SlipBet => {
      const selectionText = clean(b.selectionText, 80);
      const raw = typeof b.selection === "string" ? b.selection.toUpperCase() : null;
      // "Mateusz Sikon 3-0" (Correct Score) is the sweep and "Match Betting" the ML; "Dawid Kosmal (-2.5)"
      // is the sweep, "(+1.5)" a set spread, "(-4.5)" a points spread - whatever Gemini picked.
      const marketText = clean(b.marketText, 60);
      const market = marketPick(marketText, selectionText);
      const handicap = market === undefined ? handicapPick(selectionText) : null;
      const sel = market !== undefined ? market : (handicap?.selection ?? raw);
      const resultText = clean(b.resultText, 40);
      return {
        player1: short(clean(b.player1, 60)),
        player2: short(clean(b.player2, 60)),
        competition: clean(b.competition, 120),
        // A set total keeps which set it's on ("1st Set Total Points Over 18.5"), so two sets' bets aren't one.
        selectionText: (sel === "SET_OVER" || sel === "SET_UNDER") && marketText && !/\bset\b/i.test(selectionText ?? "") ? clean(`${marketText} ${selectionText ?? ""}`, 80) : selectionText,
        selection: isSelection(sel) ? sel : null,
        // A sweep's "Line 2.5" is sets, not a points line; an ML has none.
        pointsLine: handicap ? handicap.line : sel === "SWEEP" || sel === "ML" ? null : (number(b.pointsLine, -500, 500) ?? overUnderLine(selectionText)),
        odds: number(b.odds, 1.0001, 1000),
        stake: number(b.stake, 0.01, 1_000_000),
        result: slipResult(resultText),
        resultText,
        dateText: clean(b.dateText, 60),
        timeText: clean(b.timeText, 30),
      };
    })
    .filter((b) => b.player1 || b.player2);
}

const DATE_FORMATS = [
  "d MMM yyyy", "d MMMM yyyy", "ccc d MMM yyyy", "cccc d MMMM yyyy", "ccc, d MMM yyyy",
  "dd/MM/yyyy", "d/M/yyyy", "dd.MM.yyyy", "d.M.yyyy", "yyyy-MM-dd", "dd/MM/yy", "d/M/yy",
  "cccc d MMM yyyy", "cccc, d MMM yyyy",
];
const DATE_FORMATS_NO_YEAR = ["d MMM", "d MMMM", "ccc d MMM", "cccc d MMM", "cccc d MMMM", "ccc, d MMM", "cccc, d MMM", "dd/MM", "d/M"];
const TIME_FORMATS = ["h:mm a", "h:mma", "h:mm:ss a", "HH:mm", "H:mm", "HH:mm:ss"];

/**
 * When the bet was, from the slip's date/time text, in the user's timezone.
 * Missing year: this year (last year if that would be in the future).
 * Missing time: midday. Missing date: null (the user picks it).
 */
export function slipDate(dateText: string | null, timeText: string | null, timezone: string, now = new Date()): Date | null {
  if (!dateText) return null;
  const d = dateText.replace(/(\d+)(st|nd|rd|th)\b/gi, "$1").replace(/\s+/g, " ").trim();
  const opts = { zone: timezone, locale: "en-AU" };
  let date: DateTime | null = null;
  for (const f of DATE_FORMATS) {
    const dt = DateTime.fromFormat(d, f, opts);
    if (dt.isValid) {
      date = dt;
      break;
    }
  }
  if (!date) {
    const nowDt = DateTime.fromJSDate(now, { zone: timezone });
    for (const f of DATE_FORMATS_NO_YEAR) {
      const dt = DateTime.fromFormat(d, f, opts);
      if (dt.isValid) {
        let withYear = dt.set({ year: nowDt.year });
        if (withYear > nowDt.plus({ days: 1 })) withYear = withYear.minus({ years: 1 });
        date = withYear;
        break;
      }
    }
  }
  if (!date) return null;
  let hour = 12;
  let minute = 0;
  // "6:40am (AEDT)" -> "6:40AM": drop a timezone in brackets or at the end.
  const t = (timeText ?? "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(AEDT|AEST|ACDT|ACST|AWST|NZDT|NZST|GMT|UTC)([+-]\d+)?\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase()
    .replace(/\.(?=M)/g, "");
  for (const f of TIME_FORMATS) {
    const tm = DateTime.fromFormat(t, f, { locale: "en-AU" });
    if (t && tm.isValid) {
      hour = tm.hour;
      minute = tm.minute;
      break;
    }
  }
  return date.set({ hour, minute, second: 0, millisecond: 0 }).toJSDate();
}
