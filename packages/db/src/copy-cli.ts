/**
 * Copy everything from one database into another, e.g. from the PGlite folder the
 * bot used on a PC into the Docker Postgres:
 *
 *   pnpm db:copy --from pglite://./.data/pglite --to postgres://fgl:<password>@localhost:5432/fgl
 *
 * Stop the bot first (PGlite allows one process per folder). Both databases are
 * migrated first. A fresh target (no users yet) is emptied and filled; a target that
 * already has users is only overwritten with --replace. Rows go through JSON, so every column type survives.
 */
import { loadDotEnv, resolveDatabaseUrl } from "@fgl/core";
import { sql } from "drizzle-orm";
import { openMigratedDb, type DbHandle } from "./client";

const BATCH = 2000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function rows<T>(h: DbHandle, query: ReturnType<typeof sql>): Promise<T[]> {
  const r = (await h.db.execute(query)) as unknown as { rows: T[] };
  return r.rows;
}

/** Tables in the public schema, parents before children (by foreign keys). */
async function tablesInOrder(h: DbHandle): Promise<string[]> {
  const tables = (await rows<{ t: string }>(h, sql`select tablename as t from pg_tables where schemaname = 'public' order by tablename`)).map((r) => r.t);
  const fks = await rows<{ child: string; parent: string }>(
    h,
    sql`select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent
        from pg_constraint c join pg_namespace n on n.oid = c.connamespace
        where c.contype = 'f' and n.nspname = 'public'`,
  );
  const strip = (s: string) => s.replace(/^public\./, "").replace(/"/g, "");
  const parents = new Map(tables.map((t) => [t, new Set<string>()]));
  for (const fk of fks) if (strip(fk.child) !== strip(fk.parent)) parents.get(strip(fk.child))?.add(strip(fk.parent));
  const done: string[] = [];
  const visit = (t: string, seen: Set<string>) => {
    if (done.includes(t) || seen.has(t)) return;
    seen.add(t);
    for (const p of parents.get(t) ?? []) visit(p, seen);
    done.push(t);
  };
  for (const t of tables) visit(t, new Set());
  return done;
}

const ident = (t: string) => sql.raw(`"${t.replace(/"/g, '""')}"`);

loadDotEnv();
const from = arg("from");
const to = arg("to") ?? process.env.DATABASE_URL;
if (!from || !to) {
  console.error("Usage: pnpm db:copy --from <database url> --to <database url> [--replace]");
  process.exit(1);
}
const replace = process.argv.includes("--replace");

const src = await openMigratedDb(resolveDatabaseUrl(from));
const dst = await openMigratedDb(resolveDatabaseUrl(to));
try {
  const tables = await tablesInOrder(src);
  const counts = new Map<string, number>();
  for (const t of tables) {
    const [row] = await rows<{ n: number }>(dst, sql`select count(*)::int as n from ${ident(t)}`);
    counts.set(t, row?.n ?? 0);
  }
  // A fresh install only holds what migrations and first start load (markets, catalog): it is safe to
  // replace. Once someone has used the target (it has users), ask for --replace explicitly.
  const used = (counts.get("users") ?? 0) > 0;
  if (used && !replace) {
    console.error(`The target already has ${counts.get("users")} user(s) and their data.`);
    console.error("Run again with --replace to delete everything in the target and copy over it.");
    process.exit(1);
  }
  const wipe = tables.filter((t) => counts.get(t)! > 0);

  await dst.db.transaction(async (tx) => {
    if (wipe.length) await tx.execute(sql.raw(`truncate ${tables.map((t) => `"${t}"`).join(", ")} restart identity cascade`));
    for (const t of tables) {
      let copied = 0;
      for (let offset = 0; ; offset += BATCH) {
        const batch = await rows<{ j: string | null }>(
          src,
          sql`select json_agg(x)::text as j from (select * from ${ident(t)} order by ctid limit ${BATCH} offset ${offset}) x`,
        );
        const json = batch[0]?.j;
        if (!json) break;
        const r = (await tx.execute(sql`insert into ${ident(t)} select * from json_populate_recordset(null::${ident(t)}, ${json}::json)`)) as unknown as { rowCount?: number };
        copied += r.rowCount ?? 0;
      }
      if (copied) console.log(`${t}: ${copied} rows`);
    }
    // Move every serial/identity counter past the copied ids.
    const seqs = (await tx.execute(
      sql`select s.relname as seq, t.relname as tbl, a.attname as col
          from pg_class s
          join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
          join pg_class t on t.oid = d.refobjid
          join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
          join pg_namespace n on n.oid = s.relnamespace
          where s.relkind = 'S' and n.nspname = 'public'`,
    )) as unknown as { rows: { seq: string; tbl: string; col: string }[] };
    for (const s of seqs.rows) {
      await tx.execute(
        sql`select setval(${`"public"."${s.seq}"`}::regclass, coalesce((select max(${ident(s.col)}) from ${ident(s.tbl)}), 0) + 1, false)`,
      );
    }
  });
  console.log(`Copied ${src.kind} -> ${dst.kind}.`);
} finally {
  await src.close();
  await dst.close();
}
