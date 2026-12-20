import { randomUUID } from "node:crypto";
import { getPortfolioView } from "@fgl/commands";
import { requireSession, runtime } from "../lib/server";
import { g } from "../lib/format";
import { loadLedger } from "../lib/data";
import { balanceSeries, dailyProfit } from "../lib/series";
import { BarChart, LineChart } from "./components/charts";

const CHART_DAYS = 30;
const dayMs = (day: string) => Date.parse(`${day}T12:00:00Z`);
import { recordBuy, recordSell } from "./actions";

export const dynamic = "force-dynamic";

export default async function PortfolioPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const session = await requireSession();
  const { commandEnv } = await runtime();
  const view = await getPortfolioView(commandEnv, session.discordUserId);
  const p = view.portfolio;
  const { txs, timeZone } = await loadLedger(session);
  const now = commandEnv.now();
  const series = balanceSeries(txs, { cash: p.cash, realizedPnl: p.realized.pnl }, { now, timeZone, days: CHART_DAYS });
  const profit = dailyProfit(txs, { now, timeZone, days: CHART_DAYS });
  const profit30 = profit.reduce((n, d) => n + d.value, 0);
  const bestDay = profit.reduce((a, b) => (b.value > a.value ? b : a), profit[0]!);
  const { msg } = await searchParams;
  const active = view.listings.filter((l) => l.status === "active");
  return (
    <>
      {msg && <p className="warn">{msg}</p>}
      {!view.reconciliation.ok && <p className="warn">Ledger check failed: {view.reconciliation.issues.join("; ")}</p>}
      <p className="muted">
        {view.market.label} · {view.market.source} · snapshot {view.market.snapshotAt ?? "none"} ({view.market.freshness.status})
      </p>
      <div className="grid">
        <div className="card"><h3>Cash</h3><div className="v">{g(p.cash)}</div></div>
        <div className="card"><h3>Realized P&amp;L</h3><div className={`v ${p.realized.pnl >= 0 ? "pos" : "neg"}`}>{g(p.realized.pnl)}</div></div>
        <div className="card"><h3>Inventory cost</h3><div className="v">{g(p.costBasis)}</div></div>
        <div className="card"><h3>Deposits held</h3><div className="v">{g(p.depositsHeld)}</div></div>
        <div className="card"><h3>Projected net liquidation</h3><div className="v">{g(p.projected.netLiquidationValue)}</div><span className="muted">projection, not profit</span></div>
      </div>
      <div className="charts">
        <section>
          <h2>Realized profit, last {CHART_DAYS} days</h2>
          <p className="muted">
            Total <strong className={profit30 >= 0 ? "pos" : "neg"}>{g(profit30)}</strong>
            {bestDay.value > 0 && <> · best day {new Date(dayMs(bestDay.day)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} ({g(bestDay.value)})</>}
          </p>
          <BarChart title="Realized profit per day" bars={profit.map((d) => ({ x: dayMs(d.day), y: d.value, label: `${d.day}: ${d.value > 0 ? "+" : ""}${g(d.value)}` }))} />
        </section>
        <section>
          <h2>Cash on hand</h2>
          <p className="muted">End of each day, in {timeZone}.</p>
          <LineChart title="Cash at the end of each day" points={series.cash.map((d) => ({ x: dayMs(d.day), y: d.value, label: `${d.day}: ${g(d.value)}` }))} />
        </section>
      </div>
      <p className="muted">
        Realized = proceeds {g(p.realized.proceeds)} − cost of goods sold {g(p.realized.costOfGoodsSold)} − expenses {g(p.realized.expenses)}. Unsold inventory is never counted as profit.
      </p>

      <h2>Positions</h2>
      <div className="scroll"><table>
        <thead><tr><th>Item</th><th>Qty</th><th>Listed</th><th>Avg cost</th><th>Cost basis</th><th>Projected value</th><th>Unrealized</th></tr></thead>
        <tbody>
          {p.positions.map((x) => (
            <tr key={x.itemId}>
              <td><a href={`/items/${x.itemId}`}>{x.name}</a></td><td>{x.quantity}</td><td>{x.listedQuantity}</td><td>{g(x.averageCost)}</td><td>{g(x.totalCost)}</td>
              <td>{x.projectedValue === null ? "–" : g(x.projectedValue)}</td>
              <td className={(x.projectedPnl ?? 0) >= 0 ? "pos" : "neg"}>{x.projectedPnl === null ? "–" : g(x.projectedPnl)}</td>
            </tr>
          ))}
          {!p.positions.length && <tr><td colSpan={7} className="muted">No positions.</td></tr>}
        </tbody>
      </table></div>

      <h2>Active listings</h2>
      <div className="scroll"><table>
        <thead><tr><th>#</th><th>Item</th><th>Remaining</th><th>Price</th><th>Deposit</th></tr></thead>
        <tbody>
          {active.map((l) => (
            <tr key={l.id}><td>{l.id}</td><td><a href={`/items/${l.itemId}`}>{l.name}</a></td><td>{l.quantity}/{l.originalQuantity}</td><td>{g(l.unitPriceCopper)}</td><td>{g(l.depositCopper)}</td></tr>
          ))}
          {!active.length && <tr><td colSpan={5} className="muted">None.</td></tr>}
        </tbody>
      </table></div>

      {view.credits.length > 0 && (
        <p className="muted">
          Valuations use{" "}
          {view.credits.map((c, i) => (
            <span key={c.text}>
              {i > 0 && ", "}
              <a href={c.url} rel={c.nofollow ? "nofollow noopener" : "noopener"} target="_blank" style={{ color: "var(--gold)" }}>
                {c.text}
              </a>
            </span>
          ))}
          .
        </p>
      )}

      <h2>Record</h2>
      <form className="inline" action={recordBuy}>
        <input type="hidden" name="nonce" value={randomUUID()} />
        <label>Item<input name="item" placeholder="Copper Bar" required /></label>
        <label>Qty<input name="quantity" type="number" min={1} required /></label>
        <label>Price per unit<input name="price" placeholder="1s 40c" required /></label>
        <button type="submit">Record purchase</button>
      </form>
      <form className="inline" action={recordSell}>
        <input type="hidden" name="nonce" value={randomUUID()} />
        <label>Item<input name="item" placeholder="Bronze Bar" required /></label>
        <label>Qty<input name="quantity" type="number" min={1} required /></label>
        <label>Gross price per unit<input name="price" placeholder="2s 39c" required /></label>
        <button type="submit">Record sale (5% cut)</button>
      </form>
    </>
  );
}
