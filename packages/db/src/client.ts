import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { PGlite } from "@electric-sql/pglite";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import { sql, type ExtractTablesWithRelations } from "drizzle-orm";
import pg from "pg";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as schema from "./schema";

export type Schema = typeof schema;
/** Both drivers expose the same query builder; code is written against this type. */
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Tx = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;
/** A database handle or an open transaction on it. */
export type DbOrTx = Db | Tx;

export interface DbHandle {
  db: Db;
  kind: "postgres" | "pglite";
  close(): Promise<void>;
}

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

/**
 * Open a database from a URL:
 * - postgres://user:pass@host:5432/db  → node-postgres pool
 * - pglite://memory                    → in-memory PGlite (tests, CLI harness)
 * - pglite://./.data/pglite            → PGlite persisted in a directory (single process only)
 */
export async function openDb(url: string): Promise<DbHandle> {
  if (url.startsWith("pglite://")) {
    const target = url.slice("pglite://".length);
    const inMemory = target === "memory" || target === "";
    if (!inMemory) mkdirSync(/*turbopackIgnore: true*/ path.dirname(path.resolve(target)), { recursive: true });
    const client = inMemory ? new PGlite() : new PGlite(target);
    await client.waitReady;
    const db = drizzlePglite(client, { schema }) as unknown as Db;
    return { db, kind: "pglite", close: () => client.close() };
  }
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const db = drizzlePg(pool, { schema }) as unknown as Db;
  return { db, kind: "postgres", close: () => pool.end() };
}

export async function migrateDb(handle: DbHandle, migrationsFolder = MIGRATIONS_DIR): Promise<void> {
  if (handle.kind === "pglite") await migratePglite(handle.db as unknown as PgliteDatabase<Schema>, { migrationsFolder });
  else await migratePg(handle.db as unknown as NodePgDatabase<Schema>, { migrationsFolder });
}

/**
 * Flush PGlite's changes to its tables, so its write-ahead log can be reused.
 * PGlite has no background checkpointer: without this the log grows for as long
 * as the process runs, and after an unclean stop the next start replays all of
 * it before anything else can happen. A Postgres server does this by itself.
 */
export async function checkpointDb(handle: DbHandle): Promise<void> {
  if (handle.kind === "pglite") await handle.db.execute(sql`checkpoint`);
}

/** Open and migrate in one step. */
export async function openMigratedDb(url: string): Promise<DbHandle> {
  const handle = await openDb(url);
  await migrateDb(handle);
  return handle;
}
