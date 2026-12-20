import { formatLocal } from "@fgl/core";
import { ahCut, viewItemMarket } from "@fgl/engine";
import type { CommandEnv } from "./handlers";
import { settingsFromPreferences, userMarket } from "./handlers";

/**
 * One read model for both Discord (/portfolio) and the web dashboard, so the
 * balances they show always come from the same calculation.
 */
export async function getPortfolioView(env: CommandEnv, discordUserId: string) {
  const user = await env.ledger.ensureUser(discordUserId, { character: env.defaultCharacter });
  const { preferences, character } = await env.ledger.profile(user.id);
  const settings = settingsFromPreferences(preferences);
  const market = userMarket(env, preferences);
  const ctx = await market.context(env.now());
  const lookup = await market.lookup(ctx);
  const names = new Map(lookup.infos.map((i) => [i.id, i.name]));
  const netUnitValue = (itemId: number) => {
    const v = viewItemMarket(lookup.book(itemId), lookup.history(itemId), lookup.reference?.(itemId));
    const p = v.typicalPrice ?? v.currentLowest;
    return p === null ? null : p - ahCut(p, settings.ahCutBps);
  };
  const portfolio = await env.ledger.portfolio(user.id, netUnitValue);
  const listings = await env.ledger.listings(user.id, "all");
  const history = await env.ledger.history(user.id, 100);
  const reconciliation = await env.ledger.reconcile(user.id);
  return {
    user,
    preferences,
    character,
    market: {
      label: ctx.market.label,
      source: ctx.sourceLabel,
      freshness: ctx.freshness,
      snapshotAt: ctx.snapshot ? formatLocal(ctx.snapshot.observedAt, preferences.timezone) : null,
    },
    portfolio: { ...portfolio, positions: portfolio.positions.map((p) => ({ ...p, name: names.get(p.itemId) ?? `#${p.itemId}` })) },
    listings: listings.map((l) => ({ ...l, name: names.get(l.itemId) ?? `#${l.itemId}` })),
    history: history.map((t) => ({ ...t, itemName: t.itemId !== null ? (names.get(t.itemId) ?? `#${t.itemId}`) : null })),
    reconciliation,
    /** Credits owed for any provider data used in the valuations (AHledger requires a nofollow link). */
    credits: lookup.referenceSources.filter((p) => p.attribution.text).map((p) => ({ text: p.attribution.text, url: p.attribution.url, nofollow: p.attribution.nofollow })),
  };
}

export type PortfolioView = Awaited<ReturnType<typeof getPortfolioView>>;
