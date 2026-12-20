import { asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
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
  const sorted = rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, limit);
  // Nothing contains the text as typed: fall back to forgiving matches (typos, word order).
  if (!sorted.length) return (await rankItems(db, q, limit)).map((r) => r.item);
  return sorted;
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

// ---------------------------------------------------------------------------
// Forgiving search: typos, missing words, any word order
// ---------------------------------------------------------------------------

interface Entry {
  id: number;
  name: string;
  norm: string;
  words: string[];
  aliases: string[];
}

const CATALOG_TTL_MS = 10 * 60_000;
const catalogs = new WeakMap<object, { at: number; entries: Entry[] }>();

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Every item's name, kept in memory for ten minutes (the catalog changes rarely). */
async function catalog(db: DbOrTx): Promise<Entry[]> {
  const hit = catalogs.get(db);
  if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.entries;
  const rows = await db.select({ id: items.id, name: items.name, aliases: items.aliases }).from(items);
  const entries = rows.map((r) => {
    const norm = normalize(r.name);
    return { id: r.id, name: r.name, norm, words: norm.split(" ").filter(Boolean), aliases: r.aliases.map(normalize) };
  });
  catalogs.set(db, { at: Date.now(), entries });
  return entries;
}

function bigrams(s: string): string[] {
  const t = ` ${s} `;
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/** Dice similarity of letter pairs, 0..1. Tolerates typos and small slips. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const x = bigrams(a);
  const y = new Map<string, number>();
  for (const g of bigrams(b)) y.set(g, (y.get(g) ?? 0) + 1);
  let common = 0;
  for (const g of x) {
    const n = y.get(g);
    if (n) {
      common++;
      y.set(g, n - 1);
    }
  }
  return (2 * common) / (x.length + bigrams(b).length);
}

/** A typed word matches a name word when it starts it, or is close to it. */
function wordMatch(q: string, w: string): number {
  if (w === q) return 1;
  if (w.startsWith(q)) return 0.95;
  if (q.length >= 4 && w.length >= 4) {
    const s = similarity(q, w);
    if (s >= 0.6) return s * 0.9;
  }
  return 0;
}

/** How well `query` names this item, 0 (not at all) to 100 (exact). */
function score(query: string, qWords: string[], e: Entry): number {
  if (e.norm === query || e.aliases.includes(query)) return 100;
  if (e.norm.startsWith(query)) return 90;
  // Every typed word starts or closely matches some word of the name, in any order.
  let total = 0;
  for (const q of qWords) {
    const best = Math.max(0, ...e.words.map((w) => wordMatch(q, w)));
    if (best === 0) {
      total = -1;
      break;
    }
    total += best;
  }
  if (total > 0) {
    const fit = total / qWords.length; // 0.54..1
    const extra = Math.max(0, e.words.length - qWords.length); // prefer names without extra words
    return 60 + fit * 25 - Math.min(10, extra * 2);
  }
  if (e.norm.includes(query)) return 55;
  const s = similarity(query, e.norm);
  return s >= 0.5 ? s * 50 : 0;
}

export interface RankedItem {
  item: ItemRow;
  /** 0..100; 100 is an exact name or alias. */
  score: number;
}

/**
 * Best matches for what a player typed, most likely first. Accepts typos
 * ("coper bar"), missing or reordered words ("bar copper", "whelp gloves")
 * and item ids.
 */
export async function rankItems(db: DbOrTx, query: string, limit = 5): Promise<RankedItem[]> {
  const raw = query.trim();
  if (!raw) return [];
  if (/^\d+$/.test(raw)) {
    const rows = await db.select().from(items).where(eq(items.id, Number(raw)));
    return rows.map((item) => ({ item, score: 100 }));
  }
  const q = normalize(raw);
  if (!q) return [];
  const qWords = q.split(" ");
  const scored = (await catalog(db))
    .map((e) => ({ e, s: score(q, qWords, e) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.e.name.length - b.e.name.length || a.e.name.localeCompare(b.e.name))
    .slice(0, limit);
  if (!scored.length) return [];
  const rows = await db.select().from(items).where(inArray(items.id, scored.map((x) => x.e.id)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return scored.flatMap((x) => (byId.has(x.e.id) ? [{ item: byId.get(x.e.id)!, score: Math.round(x.s) }] : []));
}
