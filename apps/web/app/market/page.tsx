import { getPortfolioView } from "@fgl/commands";
import { requireSession, runtime } from "../../lib/server";
import { g } from "../../lib/format";
import { loadLedger, matchItems, priceHistory } from "../../lib/data";
import { priceSummary } from "../../lib/series";
import { Sparkline } from "../components/charts";

export const dynamic = "force-dynamic";

const MAX_ROWS = 40;

export default async function MarketPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const session = await requireSession();
  const { commandEnv } = await runtime();
  const { q = "" } = await searchParams;
  const view = await getPortfolioView(commandEnv, session.discordUserId);
  const { txs, preferences } = await loadLedger(session);
  const query = q.trim().slice(0, 80);
  const found = query ? await matchItems(query) : [];

  // Without a search: items you hold first, then the ones you traded most recently.
  const mine: { id: number; name: string }[] = [];
  const seen = new Set<number>();
  for (const p of view.portfolio.positions) if (!seen.has(p.itemId)) (seen.add(p.itemId), mine.push({ id: p.itemId, name: p.name }));
  for (const t of [...txs].reverse()) if (t.itemId !== null && !seen.has(t.itemId)) (seen.add(t.itemId), mine.push({ id: t.itemId, name: t.itemName ?? `#${t.itemId}` }));
  const list = (query ? found : mine).slice(0, MAX_ROWS);

  const now = commandEnv.now();
  const { ctx, history } = await priceHistory(preferences.marketKey, list.map((i) => i.id), 7);
  const held = new Map(view.portfolio.positions.map((p) => [p.itemId, p]));

  return (
    <>
      <h2>Prices</h2>
      <p className="muted">{ctx.market.label} · {ctx.sourceLabel} · last 7 days of stored lowest prices. Open an item for its 30-day chart and current listings.</p>
      <form className="inline" method="get" action="/market">
        <label className="grow">Find an item<input name="q" defaultValue={query} placeholder="Linen Cloth, Copper Ore, 2589…" autoFocus={!query && !mine.length} /></label>
        <button type="submit">Search</button>
        {query && <a href="/market" className="link">Your items</a>}
      </form>
      <h3 className="section">{query ? `Results for "${query}"` : "Your items"}</h3>
      <div className="scroll">
        <table>
          <thead><tr><th>Item</th><th>Lowest now</th><th>7-day range</th><th>7 days</th><th>Change</th><th>You hold</th></tr></thead>
          <tbody>
            {list.map((i) => {
              const pts = history.get(i.id) ?? [];
              const s = priceSummary(pts, now);
              const pos = held.get(i.id);
              return (
                <tr key={i.id}>
                  <td><a href={`/items/${i.id}`}>{i.name}</a></td>
                  <td>{s ? g(s.last) : <span className="muted">no data</span>}</td>
                  <td className="nowrap">{s ? `${g(s.low)} – ${g(s.high)}` : ""}</td>
                  <td><Sparkline values={pts.map((p) => p.minUnitPrice)} /></td>
                  <td className={s?.change7dPct == null ? "muted" : s.change7dPct >= 0 ? "pos" : "neg"}>{s?.change7dPct == null ? "–" : `${s.change7dPct >= 0 ? "▲" : "▼"} ${Math.abs(s.change7dPct)}%`}</td>
                  <td>{pos ? pos.quantity : ""}</td>
                </tr>
              );
            })}
            {!list.length && <tr><td colSpan={6} className="muted">{query ? "No items match that name." : "No items yet. Search for one above, or record a buy."}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
