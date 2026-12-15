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
 * nothing is changed on the source. --replace deletes what the target has.
 */
import { spawnSync } from "node:child_process";
import { Client } from "pg";
import { pgConfig } from "@/lib/db-config";
import { copyDatabase } from "@/lib/db-copy";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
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
  const from = arg("from") ?? process.env.FROM_DATABASE_URL;
  const to = arg("to") ?? process.env.TO_DATABASE_URL;
  const replace = process.argv.includes("--replace");
  if (!from || !to) {
    console.error('Usage: npm run db:copy -- --from "<source url>" --to "<target url>" [--replace]');
    process.exit(2);
  }
  if (describe(from) === describe(to)) {
    console.error("The source and the target are the same database.");
    process.exit(2);
  }
  console.log(`Copying ${describe(from)} -> ${describe(to)}${replace ? " (replacing what's there)" : ""}`);

  console.log("Bringing the target's tables up to date (prisma migrate deploy)...");
  const migrate = spawnSync("npx", ["prisma", "migrate", "deploy"], {
    stdio: "inherit",
    shell: process.platform === "win32",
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
