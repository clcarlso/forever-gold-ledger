/**
 * One-off provider check (PRD M0): fetch a single snapshot with the configured
 * provider and print a summary, WITHOUT storing anything. Use it to confirm the
 * house mapping against in-game prices for Copper Bar, Linen Cloth and one gear item.
 *
 *   MARKET_PROVIDER=blizzard pnpm market:probe [itemId ...]
 */
import { loadDotEnv, loadEnv, NORMAL_HORDE_US, formatMoney } from "@fgl/core";
import { createAdapter } from "@fgl/commands";
import { quoteBuy } from "@fgl/engine";

loadDotEnv();
const env = loadEnv();
const adapter = createAdapter(env);
if (!adapter) {
  console.error("MARKET_PROVIDER=none has no snapshot provider to probe. Run it as MARKET_PROVIDER=blizzard pnpm market:probe.");
  process.exit(1);
}
const ids = process.argv.slice(2).map(Number).filter(Number.isInteger);
const watch = ids.length ? ids : [2840, 2589];
console.log(`Provider: ${adapter.label}`);
console.log(`Health: ${JSON.stringify(await adapter.health())}`);
const snap = await adapter.fetchSnapshot(NORMAL_HORDE_US);
const items = new Set(snap.listings.map((l) => l.itemId));
console.log(`Observed ${snap.observedAt.toISOString()}, ${snap.listings.length} listings, ${items.size} distinct items, ${snap.listings.filter((l) => l.unitPrice === null).length} bid-only.`);
for (const id of watch) {
  const book = snap.listings.filter((l) => l.itemId === id).map((l) => ({ unitPrice: l.unitPrice, quantity: l.quantity }));
  const q = quoteBuy(book, 20);
  console.log(`Item ${id}: lowest ${q.lowestUnitPrice !== null ? formatMoney(q.lowestUnitPrice) : "none"}, ${q.availableQuantity} units; 20 would cost ${formatMoney(q.totalCost)} for ${q.filled}.`);
}
