import type { ClientBase } from "pg";

/**
 * Copy every TT Alarms table from one PostgreSQL database to another: from
 * Supabase to a database on your own computer, or back. Used by
 * `npm run db:copy` (scripts/db-copy.ts).
 *
 *  - The source is read in one read-only snapshot, so a copy is consistent
 *    even if something writes meanwhile (still: stop the app first).
 *  - Rows go across as JSON made by Postgres itself and are turned back into
 *    rows by Postgres (row_to_json / json_populate_recordset), so every type
 *    round-trips exactly: enums, arrays, JSON, timestamps, screenshots (bytea).
 *  - The target is written in one transaction: if anything fails, it's left
 *    as it was. A target that already has data is only replaced when asked.
 *  - Both must have the app's tables (run the migrations on the target first;
 *    the script does). The target may be newer than the source, not older.
 */

export interface CopyOptions {
  /** Empty the target's tables first. Without it, a target with data is refused. */
  replace?: boolean;
  log?: (message: string) => void;
}

export interface CopyReport {
  tables: { name: string; rows: number }[];
  rows: number;
}

const MIGRATIONS = "_prisma_migrations";
/** Rows read at a time: few for tables with files in them (screenshots are up to ~4 MB each). */
const PAGE_ROWS = 2000;
const PAGE_ROWS_WITH_FILES = 5;

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function tables(c: ClientBase): Promise<string[]> {
  const { rows } = await c.query<{ name: string }>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
  return rows.map((r) => r.name);
}

async function migrations(c: ClientBase): Promise<Set<string>> {
  const { rows } = await c.query<{ name: string }>(
    `SELECT migration_name AS name FROM ${q(MIGRATIONS)} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
  );
  return new Set(rows.map((r) => r.name));
}

interface Column {
  name: string;
  type: string;
  /** Can be left out (nullable, or has a default). */
  optional: boolean;
}

async function columns(c: ClientBase, table: string): Promise<Column[]> {
  const { rows } = await c.query<{ name: string; type: string; optional: boolean }>(
    `SELECT column_name AS name, data_type AS type, (is_nullable = 'YES' OR column_default IS NOT NULL) AS optional
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER'
      ORDER BY ordinal_position`,
    [table],
  );
  return rows;
}

async function primaryKey(c: ClientBase, table: string): Promise<string[]> {
  const { rows } = await c.query<{ name: string }>(
    `SELECT a.attname AS name
       FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = $1::regclass AND i.indisprimary
      ORDER BY array_position(i.indkey::int2[], a.attnum)`,
    [`public.${q(table)}`],
  );
  return rows.map((r) => r.name);
}

/** Tables in an order where each comes after the tables it refers to (its foreign keys). */
export async function insertOrder(c: ClientBase, names: string[]): Promise<string[]> {
  const { rows } = await c.query<{ child: string; parent: string }>(
    `SELECT ch.relname AS child, pa.relname AS parent
       FROM pg_constraint k
       JOIN pg_class ch ON ch.oid = k.conrelid
       JOIN pg_class pa ON pa.oid = k.confrelid
       JOIN pg_namespace n ON n.oid = ch.relnamespace
      WHERE k.contype = 'f' AND n.nspname = 'public'`,
  );
  const wanted = new Set(names);
  const parents = new Map(names.map((n) => [n, new Set<string>()]));
  // A table referring to itself is fine: Postgres checks those at the end of each insert.
  for (const r of rows) if (wanted.has(r.child) && wanted.has(r.parent) && r.child !== r.parent) parents.get(r.child)!.add(r.parent);
  const out: string[] = [];
  const done = new Set<string>();
  while (out.length < names.length) {
    const next = names.filter((n) => !done.has(n) && [...parents.get(n)!].every((p) => done.has(p)));
    if (!next.length) throw new Error(`These tables refer to each other in a loop: ${names.filter((n) => !done.has(n)).join(", ")}`);
    for (const n of next) {
      out.push(n);
      done.add(n);
    }
  }
  return out;
}

async function hasRows(c: ClientBase, table: string): Promise<boolean> {
  const { rows } = await c.query<{ any: boolean }>(`SELECT EXISTS (SELECT 1 FROM ${q(table)}) AS any`);
  return rows[0].any;
}

async function count(c: ClientBase, table: string): Promise<number> {
  const { rows } = await c.query<{ n: string }>(`SELECT COUNT(*) AS n FROM ${q(table)}`);
  return Number(rows[0].n);
}

/** Copy every table of `from` into `to`. Both are connected clients; nothing is changed on `from`. */
export async function copyDatabase(from: ClientBase, to: ClientBase, opts: CopyOptions = {}): Promise<CopyReport> {
  const log = opts.log ?? (() => {});

  const fromTables = await tables(from);
  const toTables = await tables(to);
  if (!fromTables.includes(MIGRATIONS)) throw new Error("The source has no TT Alarms tables (no _prisma_migrations table). Check its address.");
  if (!toTables.includes(MIGRATIONS)) throw new Error("The target has no TT Alarms tables yet: run the migrations on it first (npm run db:copy does).");

  const fromMigrations = await migrations(from);
  const toMigrations = await migrations(to);
  const missing = [...fromMigrations].filter((m) => !toMigrations.has(m));
  if (missing.length) {
    throw new Error(`The target is behind the source (missing migrations: ${missing.join(", ")}). Run the migrations on the target with this version of the app.`);
  }

  const names = fromTables.filter((t) => t !== MIGRATIONS);
  const notInTarget = names.filter((t) => !toTables.includes(t));
  if (notInTarget.length) throw new Error(`The target has no table ${notInTarget.join(", ")}.`);

  const plan: { name: string; cols: string[]; key: string[]; pageRows: number }[] = [];
  for (const name of await insertOrder(to, names)) {
    const src = await columns(from, name);
    const dst = await columns(to, name);
    const lost = src.filter((s) => !dst.some((d) => d.name === s.name));
    if (lost.length) throw new Error(`The target's ${name} table has no column ${lost.map((l) => l.name).join(", ")}: its data would be lost.`);
    const unfilled = dst.filter((d) => !d.optional && !src.some((s) => s.name === d.name));
    if (unfilled.length) throw new Error(`The source has no ${name}.${unfilled.map((u) => u.name).join(", ")}, which the target needs.`);
    const key = await primaryKey(from, name);
    if (!key.length) throw new Error(`The ${name} table has no primary key.`);
    plan.push({ name, cols: src.map((s) => s.name), key, pageRows: src.some((s) => s.type === "bytea") ? PAGE_ROWS_WITH_FILES : PAGE_ROWS });
  }

  if (!opts.replace) {
    const filled = [];
    for (const t of plan) if (await hasRows(to, t.name)) filled.push(t.name);
    if (filled.length) throw new Error(`The target already has data (${filled.join(", ")}). Add --replace to delete it and copy over it.`);
  }

  const report: CopyReport = { tables: [], rows: 0 };
  // One consistent, read-only snapshot of the source; one transaction on the target.
  await from.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await from.query("SET LOCAL bytea_output = 'hex'");
  await to.query("BEGIN");
  try {
    if (opts.replace) await to.query(`TRUNCATE ${plan.map((t) => q(t.name)).join(", ")} CASCADE`);
    for (const t of plan) {
      const table = q(t.name);
      const key = t.key.map(q).join(", ");
      const cols = t.cols.map(q).join(", ");
      let last: string | null = null;
      let copied = 0;
      for (;;) {
        // Each row as JSON, plus its key on its own: where the next page starts.
        const select = `SELECT row_to_json(t)::text AS row, (SELECT row_to_json(k)::text FROM (SELECT ${t.key.map((c) => `t.${q(c)}`).join(", ")}) k) AS key FROM ${table} t`;
        const page: { rows: { row: string; key: string }[] } =
          last === null
            ? await from.query<{ row: string; key: string }>(`${select} ORDER BY ${key} LIMIT ${t.pageRows}`)
            : await from.query<{ row: string; key: string }>(
                `${select} WHERE (${key}) > (SELECT ${key} FROM json_populate_record(NULL::${table}, $1::json)) ORDER BY ${key} LIMIT ${t.pageRows}`,
                [last],
              );
        if (!page.rows.length) break;
        await to.query(`INSERT INTO ${table} (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${table}, $1::json)`, [
          `[${page.rows.map((r) => r.row).join(",")}]`,
        ]);
        copied += page.rows.length;
        last = page.rows[page.rows.length - 1].key;
        if (page.rows.length < t.pageRows) break;
      }
      const expected = await count(from, t.name);
      const got = await count(to, t.name);
      if (got !== expected || copied !== expected) throw new Error(`${t.name}: copied ${got} rows of ${expected}.`);
      log(`${t.name}: ${copied.toLocaleString()} rows`);
      report.tables.push({ name: t.name, rows: copied });
      report.rows += copied;
    }
    await to.query("COMMIT");
  } catch (err) {
    await to.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await from.query("ROLLBACK").catch(() => {});
  }
  return report;
}
