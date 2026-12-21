import { HEALTH_LABELS, SECTOR_LABELS } from "@fgl/engine";
import { requireSession } from "../../lib/server";
import { economy, loadLedger } from "../../lib/data";
import { LineChart } from "../components/charts";

export const dynamic = "force-dynamic";

const dayMs = (key: string) => Date.parse(`${key}T12:00:00Z`);
const dayLabel = (key: string) => new Date(dayMs(key)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "▲ 1.2%", "▼ 0.4%", "flat", "–". */
function move(bps: number | null): string {
  if (bps === null) return "–";
  if (Math.abs(bps) < 5) return "flat";
  const p = Math.abs(bps / 100);
  return `${bps > 0 ? "▲" : "▼"} ${p.toFixed(p < 10 ? 1 : 0)}%`;
}
const tone = (bps: number | null) => (bps === null || Math.abs(bps) < 5 ? "muted" : bps > 0 ? "neg" : "pos"); // rising prices = gold losing value

export default async function EconomyPage() {
  const session = await requireSession();
  const { preferences, timeZone } = await loadLedger(session);
  const { ctx, report: r } = await economy(preferences.marketKey, timeZone);
  const credit = ctx.snapshot?.provider === "blizzard" ? "Data: Blizzard Entertainment" : `Data: ${ctx.sourceLabel}`;
  const loss = r.buyingPowerBps === null ? null : 10_000 - r.buyingPowerBps;
  const health = r.health ? HEALTH_LABELS[r.health.band] : null;

  return (
    <div className="wow">
      <h2>Economy</h2>
      <p className="muted">
        The Forever Commodity Index follows {r.basketSize} everyday raw materials (ore, cloth, herbs, leather, enchanting dust, potions), like the S&amp;P 500 does for stocks.
        Above 100 means things cost more than on {r.baseDay ? dayLabel(r.baseDay) : "the first day"}, so each gold coin buys less. {ctx.market.label} · last 30 days.
      </p>
      {r.needs && <p className="warn">Still learning: {r.needs}.</p>}

      <div className="grid">
        <div className="card"><h3>Index</h3><div className="v">{r.index === null ? "–" : r.index.toFixed(1)}</div><div className="muted">100 = {r.baseDay ? dayLabel(r.baseDay) : "–"}</div></div>
        <div className="card"><h3>Today</h3><div className={`v ${tone(r.change1dBps)}`}>{move(r.change1dBps)}</div></div>
        <div className="card"><h3>{r.weekDays >= 7 ? "This week" : `Last ${r.weekDays} days`}</h3><div className={`v ${tone(r.change7dBps)}`}>{move(r.change7dBps)}</div><div className="muted">{r.monthlyPaceBps !== null ? `~${Math.round(r.monthlyPaceBps / 100)}% a month at this pace` : ""}</div></div>
        <div className="card"><h3>Gold buying power</h3><div className={`v ${tone(loss)}`}>{loss === null ? "–" : Math.abs(loss) < 10 ? "unchanged" : `${Math.abs(loss / 100).toFixed(1)}% ${loss > 0 ? "less" : "more"}`}</div><div className="muted">{r.index !== null && Math.round(r.index) !== 100 ? `100g then = ${Math.round(r.index)}g now` : ""}</div></div>
        <div className="card"><h3>Economy health</h3><div className="v">{r.health ? `${r.health.score}/100` : "–"}</div><div className="muted">{health ? `${health.emoji} ${health.name}` : ""}</div></div>
      </div>

      <div className="charts">
        <div>
          <h2>Commodity index</h2>
          <p className="muted">Daily level, 100 = first day.</p>
          <LineChart title="Forever Commodity Index" fractional format={(v) => String(v)} points={r.days.map((d) => ({ x: dayMs(d.day), y: d.index, label: `${dayLabel(d.day)}: ${d.index.toFixed(1)} (${move(d.changeBps)}) · ${d.items} items priced` }))} />
        </div>
        <div className="health">
          <h2>Economy health</h2>
          <p className="muted">0-100: 80+ booming, 60+ healthy, 40+ mixed, 20+ weak, below that stressed.</p>
          <LineChart title="Economy health score" zero format={(v) => String(v)} points={r.days.filter((d) => d.health !== null).map((d) => ({ x: dayMs(d.day), y: d.health!, label: `${dayLabel(d.day)}: ${d.health}/100` }))} />
        </div>
      </div>

      {r.health && (
        <>
          <h3 className="section">Health check</h3>
          <div className="scroll"><table>
            <thead><tr><th>Part</th><th>Score</th><th>Reading</th></tr></thead>
            <tbody>{r.health.parts.map((p) => <tr key={p.key}><td>{p.label}</td><td>{p.score}</td><td>{p.note}</td></tr>)}</tbody>
          </table></div>
        </>
      )}

      <h3 className="section">Sectors</h3>
      <div className="scroll"><table>
        <thead><tr><th>Sector</th><th>Items</th><th>Weight</th><th>Level</th><th>{r.weekDays >= 7 ? "7 days" : `${r.weekDays} days`}</th></tr></thead>
        <tbody>
          {r.sectors.map((s) => (
            <tr key={s.sector}><td>{SECTOR_LABELS[s.sector].emoji} {SECTOR_LABELS[s.sector].name}</td><td>{s.items}</td><td>{Math.round(s.weight * 100)}%</td><td>{s.index.toFixed(1)}</td><td className={tone(s.change7dBps)}>{move(s.change7dBps)}</td></tr>
          ))}
          {!r.sectors.length && <tr><td colSpan={5} className="muted">No basket prices stored yet.</td></tr>}
        </tbody>
      </table></div>

      {r.drivers.length > 0 && (
        <>
          <h3 className="section">What moved the index</h3>
          <div className="scroll"><table>
            <thead><tr><th>Item</th><th>Weight</th><th>Price change</th><th>Push on index</th></tr></thead>
            <tbody>
              {r.drivers.slice(0, 10).map((d) => (
                <tr key={d.id}><td><a className="item" href={`/items/${d.id}`}>[{d.name}]</a></td><td>{(d.weight * 100).toFixed(1)}%</td><td className={tone(d.changeBps)}>{move(d.changeBps)}</td><td>{d.contributionBps >= 0 ? "+" : "−"}{Math.abs(d.contributionBps / 100).toFixed(2)}%</td></tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}
      <p className="muted">
        Basket {r.coveredItems} of {r.basketSize} items seen · {r.weighting === "traded" ? "weighted by gold traded (estimated sales)" : r.weighting === "listed" ? "weighted by gold listed" : "no weights yet"}, no item over 8% · each item&apos;s daily price is the median of its hourly lowest buyouts · {credit}
      </p>
    </div>
  );
}
