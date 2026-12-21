import "server-only";
import { getHistory, getItems, latestSnapshot, searchItems, getBook } from "@fgl/market";
import { userMarket } from "@fgl/commands";
import { runtime } from "./server";
import type { Session } from "./session";

/** Days of stored hourly prices shown on item charts (Blizzard allows keeping 30). */
export const PRICE_DAYS = 30;

/** The signed-in user's whole ledger, oldest first, with item names. */
export async function loadLedger(session: Session) {
  const { commandEnv: env } = await runtime();
  const user = await env.ledger.ensureUser(session.discordUserId, { character: env.defaultCharacter });
  const { preferences } = await env.ledger.profile(user.id);
  const txs = await env.ledger.allTransactions(user.id);
  const ids = [...new Set(txs.map((t) => t.itemId).filter((x): x is number => x !== null))];
  const names = new Map((await getItems(env.db, ids)).map((i) => [i.id, i.name]));
  return {
    user,
    preferences,
    timeZone: preferences.timezone,
    txs: txs.map((t) => ({ ...t, itemName: t.itemId !== null ? (names.get(t.itemId) ?? `#${t.itemId}`) : null })),
    names,
  };
}

/** Item ids whose name matches a search box (empty list = nothing matched). */
export async function matchItems(query: string): Promise<{ id: number; name: string }[]> {
  const { commandEnv: env } = await runtime();
  const q = query.trim();
  if (!q) return [];
  if (/^\d+$/.test(q)) return (await getItems(env.db, [Number(q)])).map((i) => ({ id: i.id, name: i.name }));
  return (await searchItems(env.db, q, 25)).map((i) => ({ id: i.id, name: i.name }));
}

/** Stored lowest-price history for items on the user's auction house. */
export async function priceHistory(marketKey: string, itemIds: number[], days = PRICE_DAYS) {
  const { commandEnv: env } = await runtime();
  const market = userMarket(env, { marketKey });
  const ctx = await market.context(env.now());
  const until = new Date(env.now().getTime() + 60_000);
  const since = new Date(until.getTime() - days * 86_400_000);
  const history = await getHistory(env.db, ctx.market.id, itemIds, since, until, market.ignoredProviders);
  return { ctx, history };
}

/** Current order book (cheapest first) from the newest stored snapshot. */
export async function currentBook(marketKey: string, itemId: number) {
  const { commandEnv: env } = await runtime();
  const market = userMarket(env, { marketKey });
  const ctx = await market.context(env.now());
  const snap = ctx.snapshot ?? (await latestSnapshot(env.db, ctx.market.id, market.ignoredProviders));
  if (!snap) return [];
  return getBook(env.db, snap.id, itemId, ctx.market.key);
}

/** The Forever Commodity Index and economy health for the user's auction house (last 30 days). */
export async function economy(marketKey: string, timeZone: string) {
  const { commandEnv: env } = await runtime();
  const market = userMarket(env, { marketKey });
  const ctx = await market.context(env.now());
  return { ctx, report: await market.economy(ctx, timeZone, PRICE_DAYS) };
}
