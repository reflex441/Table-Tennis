/**
 * Copy all of TT Alarms' data from one database to another:
 *
 *   npm run db:copy -- --from "<source url>" --to "<target url>" [--replace]
 *
 * e.g. Supabase -> the database on your computer, or back again. The
 * addresses can also come from FROM_DATABASE_URL and TO_DATABASE_URL. For
 * Supabase, use the Session pooler address (port 5432), not the Transaction
 * pooler (6543). Stop the app (and the cron job) first, so nothing changes
 * while it copies. It first brings the target's tables up to date
 * (prisma migrate deploy), then copies every table in one transaction;
 * nothing is changed on the source. --replace (or COPY_REPLACE=1) deletes what
 * the target has. On Windows, putting the addresses in FROM_DATABASE_URL and
 * TO_DATABASE_URL avoids PowerShell / npm.cmd changing special characters.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { Client } from "pg";
import { pgConfig } from "@/lib/db-config";
import { copyDatabase } from "@/lib/db-copy";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/**
 * A database address as pasted: a whole .env line (DIRECT_URL="...") and
 * surrounding quotes or spaces are taken off. Exits with a clear message when
 * it isn't a postgresql:// address (without showing the password).
 */
function address(which: "--from" | "--to", raw: string): string {
  let v = raw.trim().replace(/^[A-Z_]+=/, "").trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) v = v.slice(1, -1).trim();
  let ok = false;
  try {
    const u = new URL(v);
    ok = (u.protocol === "postgresql:" || u.protocol === "postgres:") && u.hostname !== "";
  } catch {
    ok = false;
  }
  if (!ok) {
    console.error(
      `The ${which} address isn't a database address: it must start with postgresql:// (it starts with "${v.slice(0, 11)}"). ` +
        "Paste only the address, and if it still fails, put it in an environment variable instead of the command line (see README, Moving your data). " +
        "A password with special characters (@ # / ? % & ^ $ :) must be written URL-encoded, e.g. @ as %40.",
    );
    process.exit(2);
  }
  return v;
}

/** The address without its password, for messages. */
function describe(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return "(not a valid address)";
  }
}

async function main() {
  const rawFrom = arg("from") ?? process.env.FROM_DATABASE_URL;
  const rawTo = arg("to") ?? process.env.TO_DATABASE_URL;
  const replace = process.argv.includes("--replace") || /^(1|true|yes)$/i.test(process.env.COPY_REPLACE ?? "");
  if (!rawFrom || !rawTo) {
    console.error('Usage: npm run db:copy -- --from "<source url>" --to "<target url>" [--replace]');
    console.error("   or: set FROM_DATABASE_URL and TO_DATABASE_URL (and COPY_REPLACE=1), then npm run db:copy");
    process.exit(2);
  }
  const from = address("--from", rawFrom);
  const to = address("--to", rawTo);
  if (describe(from) === describe(to)) {
    console.error("The source and the target are the same database.");
    process.exit(2);
  }
  console.log(`Copying ${describe(from)} -> ${describe(to)}${replace ? " (replacing what's there)" : ""}`);

  console.log("Bringing the target's tables up to date (prisma migrate deploy)...");
  // The Prisma CLI run with this Node directly: no shell, so nothing in the address is reinterpreted.
  const migrate = spawnSync(process.execPath, [path.join(process.cwd(), "node_modules", "prisma", "build", "index.js"), "migrate", "deploy"], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: to, DIRECT_URL: to },
  });
  if (migrate.status !== 0) {
    console.error("The migrations failed on the target, so nothing was copied.");
    process.exit(1);
  }

  const source = new Client(pgConfig(from, false));
  const target = new Client(pgConfig(to, false));
  await source.connect();
  await target.connect();
  try {
    const started = Date.now();
    const report = await copyDatabase(source, target, { replace, log: (m) => console.log(`  ${m}`) });
    console.log(`Done: ${report.rows.toLocaleString()} rows in ${report.tables.length} tables, ${Math.round((Date.now() - started) / 1000)} s.`);
  } finally {
    await source.end().catch(() => {});
    await target.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error(`No data was copied (the target is as it was): ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
