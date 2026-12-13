/**
 * Export one account's bets to CSV files (opens in Excel / Google Sheets).
 *
 *   npm run export-bets -- "Lyu"            (the account's display name, as on the leaderboard)
 *   npm run export-bets -- --id <accountId> (when two accounts share a name)
 *
 * Writes exports/<name>-table-tennis-bets.csv and, if the account has any,
 * exports/<name>-nba-bets.csv. Only the betting record: no email, password,
 * picture or sign-in details. Reads DATABASE_URL from .env.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DateTime } from "luxon";
import { db } from "@/lib/db";

type Cell = string | number | null | undefined;

const csvCell = (v: Cell): string => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// The BOM makes Excel read the file as UTF-8 (accented player names).
const toCsv = (header: string[], rows: Cell[][]) => "﻿" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
const num = (v: number | null | undefined, dp = 2) => (v === null || v === undefined ? null : Math.round(v * 10 ** dp) / 10 ** dp);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const local = (d: Date, zone: string) => DateTime.fromJSDate(d).setZone(zone).toFormat("yyyy-MM-dd HH:mm");
const safeName = (s: string) => s.replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^_+|_+$/g, "") || "account";

function parseArgs(argv: string[]): { id?: string; name?: string } {
  const i = argv.indexOf("--id");
  if (i >= 0) return { id: argv[i + 1] };
  const name = argv.filter((a) => !a.startsWith("--")).join(" ").trim();
  return name ? { name } : {};
}

async function main() {
  const { id, name } = parseArgs(process.argv.slice(2));
  if (!id && !name) {
    console.error('Usage: npm run export-bets -- "Display name"   or   npm run export-bets -- --id <accountId>');
    process.exit(1);
  }
  const prisma = db();

  const users = await prisma.user.findMany({
    where: id ? { id } : { name: { equals: name, mode: "insensitive" } },
    select: { id: true, name: true, createdAt: true, _count: { select: { matches: true, nbaBets: true } } },
  });
  if (users.length === 0) {
    const like = name ? await prisma.user.findMany({ where: { name: { contains: name, mode: "insensitive" } }, select: { id: true, name: true } }) : [];
    console.error(`No account ${id ? `with id ${id}` : `named "${name}"`}.`);
    if (like.length) console.error("Similar names:\n" + like.map((u) => `  ${u.name}  (--id ${u.id})`).join("\n"));
    process.exit(1);
  }
  if (users.length > 1) {
    console.error(`${users.length} accounts are named "${name}". Run it again with --id:`);
    for (const u of users) console.error(`  --id ${u.id}  (created ${u.createdAt.toISOString().slice(0, 10)}, ${u._count.matches} matches, ${u._count.nbaBets} NBA bets)`);
    process.exit(1);
  }
  const user = users[0];

  // Table tennis: every match of the account that has a bet.
  const matches = await prisma.match.findMany({
    where: { userId: user.id, bet: { isNot: null } },
    orderBy: { startsAt: "asc" },
    select: {
      startsAt: true,
      timezone: true,
      player1: true,
      player2: true,
      competition: true,
      playType: true,
      statistics: { select: { selection: true, pointsLine: true, ouStats: true, ouHitRate: true, edge: true } },
      bet: {
        select: {
          stake: true,
          odds: true,
          result: true,
          profit: true,
          placedAt: true,
          settledAt: true,
          legs: { orderBy: { position: "asc" }, select: { selection: true, stake: true, odds: true, result: true, profit: true, playType: true } },
        },
      },
    },
  });

  const ttHeader = [
    "match_start_local",
    "timezone",
    "match_start_utc",
    "player1",
    "player2",
    "competition",
    "play_type",
    "pick",
    "points_line",
    "stake_units",
    "odds",
    "result",
    "profit_units",
    "legs",
    "ou_stats",
    "ou_hit_rate",
    "edge",
    "placed_at_utc",
    "settled_at_utc",
  ];
  const ttRows: Cell[][] = matches.map((m) => {
    const b = m.bet!;
    const s = m.statistics;
    const legs = b.legs.map((l) => `${l.selection} ${num(l.stake)}u${l.odds ? ` @${l.odds}` : ""} ${l.result}${l.profit !== null ? ` ${num(l.profit)}u` : ""}${l.playType ? ` (${l.playType})` : ""}`);
    return [
      local(m.startsAt, m.timezone),
      m.timezone,
      iso(m.startsAt),
      m.player1,
      m.player2,
      m.competition,
      m.playType,
      b.legs.length ? b.legs.map((l) => l.selection).join(" + ") : (s?.selection ?? null),
      s?.pointsLine ?? null,
      num(b.stake),
      b.odds,
      b.result,
      num(b.profit),
      legs.join("; "),
      s?.ouStats ?? null,
      num(s?.ouHitRate),
      num(s?.edge),
      iso(b.placedAt),
      iso(b.settledAt),
    ];
  });

  const nba = await prisma.nbaBet.findMany({
    where: { userId: user.id },
    orderBy: { placedAt: "asc" },
    select: {
      placedAt: true,
      tipster: true,
      pick: true,
      market: true,
      game: true,
      player: true,
      stat: true,
      line: true,
      side: true,
      team: true,
      stake: true,
      odds: true,
      bookmaker: true,
      result: true,
      profit: true,
      settledAt: true,
    },
  });
  const nbaHeader = ["placed_at_utc", "tipster", "pick", "market", "game", "player", "stat", "line", "side", "team", "stake_units", "odds", "bookmaker", "result", "profit_units", "settled_at_utc"];
  const nbaRows: Cell[][] = nba.map((b) => [
    iso(b.placedAt),
    b.tipster,
    b.pick,
    b.market,
    b.game,
    b.player,
    b.stat,
    b.line,
    b.side,
    b.team,
    num(b.stake),
    b.odds,
    b.bookmaker,
    b.result,
    num(b.profit),
    iso(b.settledAt),
  ]);

  const dir = join(process.cwd(), "exports");
  mkdirSync(dir, { recursive: true });
  const base = safeName(user.name);
  const ttFile = join(dir, `${base}-table-tennis-bets.csv`);
  writeFileSync(ttFile, toCsv(ttHeader, ttRows));
  console.log(`Saved ${ttRows.length} table tennis bets: ${ttFile}`);
  if (nbaRows.length) {
    const nbaFile = join(dir, `${base}-nba-bets.csv`);
    writeFileSync(nbaFile, toCsv(nbaHeader, nbaRows));
    console.log(`Saved ${nbaRows.length} NBA bets: ${nbaFile}`);
  }

  // The same totals as the leaderboard (settled bets, all play types), to check the export against it.
  const settled = matches.map((m) => m.bet!).filter((b) => b.result !== "PENDING" && b.profit !== null);
  const won = settled.filter((b) => b.result === "WON").length;
  const lost = settled.filter((b) => b.result === "LOST").length;
  const staked = settled.reduce((t, b) => t + (b.result === "VOID" ? 0 : b.stake), 0);
  const profit = settled.reduce((t, b) => t + (b.profit ?? 0), 0);
  console.log(
    `${user.name}: ${settled.length} settled bets · ${won}W-${lost}L · ${profit >= 0 ? "+" : ""}${num(profit)}u · ROI ${staked ? `${num((profit / staked) * 100)}%` : "-"}` +
      ` (${ttRows.length - settled.length} pending)`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db().$disconnect());
