import { notFound } from "next/navigation";
import { formatLocal } from "@fgl/core";
import { getItem } from "@fgl/market";
import { getPortfolioView } from "@fgl/commands";
import { requireSession, runtime } from "../../../lib/server";
import { g } from "../../../lib/format";
import { PRICE_DAYS, currentBook, loadLedger, priceHistory } from "../../../lib/data";
import { downsample, ledgerTotals, priceSummary } from "../../../lib/series";
import { LineChart } from "../../components/charts";

export const dynamic = "force-dynamic";

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) notFound();
  const { commandEnv } = await runtime();
  const item = await getItem(commandEnv.db, Number(id));
  if (!item) notFound();

  const { txs, preferences, timeZone } = await loadLedger(session);
  const view = await getPortfolioView(commandEnv, session.discordUserId);
  const { ctx, history } = await priceHistory(preferences.marketKey, [item.id], PRICE_DAYS);
  const points = history.get(item.id) ?? [];
  const summary = priceSummary(points, commandEnv.now());
  const book = (await currentBook(preferences.marketKey, item.id)).filter((l) => l.unitPrice !== null).sort((a, b) => a.unitPrice! - b.unitPrice!);
  const position = view.portfolio.positions.find((p) => p.itemId === item.id);
  const mine = txs.filter((t) => t.itemId === item.id).reverse();
  const totals = ledgerTotals(mine);
  const chartPts = downsample(points, 240);
  const when = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
  const credit = ctx.snapshot?.provider === "blizzard" ? "Data: Blizzard Entertainment" : `Data: ${ctx.sourceLabel}`;

  return (
    <>
      <p className="muted"><a href="/market">← Prices</a></p>
      <h2>{item.name}</h2>
      <p className="muted">Item {item.id} · {item.category} · {ctx.market.label}{item.vendorSellCopper ? ` · vendor sell ${g(item.vendorSellCopper)}` : ""}</p>

      <div className="grid">
        <div className="card"><h3>Lowest now</h3><div className="v">{book[0] ? g(book[0].unitPrice!) : summary ? g(summary.last) : "–"}</div></div>
        <div className="card"><h3>Normal ({PRICE_DAYS}d median)</h3><div className="v">{summary ? g(summary.median) : "–"}</div></div>
        <div className="card"><h3>{PRICE_DAYS}-day range</h3><div className="v small">{summary ? `${g(summary.low)} – ${g(summary.high)}` : "–"}</div></div>
        <div className="card"><h3>7-day change</h3><div className={`v ${summary?.change7dPct == null ? "" : summary.change7dPct >= 0 ? "pos" : "neg"}`}>{summary?.change7dPct == null ? "–" : `${summary.change7dPct >= 0 ? "▲" : "▼"} ${Math.abs(summary.change7dPct)}%`}</div></div>
      </div>

      <div className="charts">
        <section>
          <h2>Lowest price, last {PRICE_DAYS} days</h2>
          <LineChart title={`Lowest price of ${item.name}`} xLabel={when} points={chartPts.map((p) => ({ x: p.observedAt.getTime(), y: p.minUnitPrice, label: `${formatLocal(p.observedAt, timeZone)}: ${g(p.minUnitPrice)}` }))} />
        </section>
        <section>
          <h2>Units listed</h2>
          <LineChart zero title={`Units listed of ${item.name}`} xLabel={when} format={(v) => v.toLocaleString("en-US")} points={chartPts.map((p) => ({ x: p.observedAt.getTime(), y: p.totalQuantity, label: `${formatLocal(p.observedAt, timeZone)}: ${p.totalQuantity.toLocaleString("en-US")} listed` }))} />
        </section>
      </div>
      <p className="muted">{summary ? `${summary.samples} hourly prices stored.` : "No prices stored for this item yet."} {credit}.</p>

      <div className="charts">
        <section>
          <h2>Your position</h2>
          {position ? (
            <p>
              {position.quantity} held ({position.listedQuantity} listed) · avg cost {g(position.averageCost)} · cost basis {g(position.totalCost)}
              {position.projectedPnl !== null && <> · unrealized <span className={position.projectedPnl >= 0 ? "pos" : "neg"}>{g(position.projectedPnl)}</span></>}
            </p>
          ) : (
            <p className="muted">You don&apos;t hold any.</p>
          )}
          <p className="muted">Lifetime: spent {g(totals.bought)} · sold for {g(totals.sold)} · realized <span className={totals.realized >= 0 ? "pos" : "neg"}>{g(totals.realized)}</span></p>
        </section>
        <section>
          <h2>Cheapest listings</h2>
          <div className="scroll">
            <table>
              <thead><tr><th>Price each</th><th>Qty</th><th>Running total</th></tr></thead>
              <tbody>
                {(() => {
                  let qty = 0;
                  return book.slice(0, 8).map((l, i) => {
                    qty += l.quantity;
                    return <tr key={i}><td>{g(l.unitPrice!)}</td><td>{l.quantity}</td><td className="muted">{qty}</td></tr>;
                  });
                })()}
                {!book.length && <tr><td colSpan={3} className="muted">No listings in the latest snapshot.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <h2>Your trades</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>#</th><th>When</th><th>Kind</th><th>Qty</th><th>Unit price</th><th>Cash change</th><th>Realized</th></tr></thead>
          <tbody>
            {mine.slice(0, 50).map((t) => (
              <tr key={t.id} className={t.reversedById ? "undone" : undefined}>
                <td>{t.id}</td><td className="nowrap">{formatLocal(t.occurredAt, timeZone)}</td><td><span className={`tag tag-${t.kind}`}>{t.kind}</span></td>
                <td>{t.quantity ?? ""}</td><td>{t.unitPriceCopper !== null ? g(t.unitPriceCopper) : ""}</td>
                <td className={t.cashDeltaCopper >= 0 ? "pos" : "neg"}>{g(t.cashDeltaCopper)}</td>
                <td>{t.realizedPnlDeltaCopper ? g(t.realizedPnlDeltaCopper) : ""}</td>
              </tr>
            ))}
            {!mine.length && <tr><td colSpan={7} className="muted">No trades of this item yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {mine.length > 50 && <p><a className="link" href={`/ledger?item=${encodeURIComponent(item.name)}`}>All {mine.length} trades in the ledger →</a></p>}
    </>
  );
}
