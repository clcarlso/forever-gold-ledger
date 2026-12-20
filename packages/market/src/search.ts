import { asc, eq, ilike, or, sql } from "drizzle-orm";
import { items, type DbOrTx } from "@fgl/db";
import type { ItemRow } from "./repository";

export type ItemResolution =
  | { kind: "found"; item: ItemRow }
  | { kind: "ambiguous"; options: ItemRow[] }
  | { kind: "not-found"; query: string };

/** Search by item id, exact name, alias, prefix, then substring. */
export async function searchItems(db: DbOrTx, query: string, limit = 10): Promise<ItemRow[]> {
  const q = query.trim();
  if (!q) return db.select().from(items).orderBy(asc(items.name)).limit(limit);
  if (/^\d+$/.test(q)) return db.select().from(items).where(eq(items.id, Number(q)));
  const lower = q.toLowerCase();
  const escaped = lower.replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = await db
    .select()
    .from(items)
    .where(or(sql`lower(${items.name}) = ${lower}`, sql`${lower} = ANY(${items.aliases})`, ilike(items.name, `%${escaped}%`)))
    .limit(200);
  const rank = (r: ItemRow) => {
    const name = r.name.toLowerCase();
    if (name === lower) return 0;
    if (r.aliases.includes(lower)) return 1;
    if (name.startsWith(lower)) return 2;
    return 3;
  };
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, limit);
}

/** Resolve user input to exactly one item, or report ambiguity so the player can choose. */
export async function resolveItem(db: DbOrTx, query: string): Promise<ItemResolution> {
  const rows = await searchItems(db, query, 25);
  const lower = query.trim().toLowerCase();
  if (/^\d+$/.test(lower)) return rows[0] ? { kind: "found", item: rows[0] } : { kind: "not-found", query };
  const exact = rows.filter((r) => r.name.toLowerCase() === lower || r.aliases.includes(lower));
  if (exact.length === 1) return { kind: "found", item: exact[0]! };
  if (exact.length > 1) return { kind: "ambiguous", options: exact };
  if (rows.length === 1) return { kind: "found", item: rows[0]! };
  if (rows.length === 0) return { kind: "not-found", query };
  return { kind: "ambiguous", options: rows.slice(0, 10) };
}
