import { randomUUID } from "node:crypto";
import { getPortfolioView } from "@fgl/commands";
import { formatLocal } from "@fgl/core";
import { requireSession, runtime } from "../../lib/server";
import { g } from "../../lib/format";
import { undoLatest } from "../actions";

export const dynamic = "force-dynamic";

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const session = await requireSession();
  const { commandEnv } = await runtime();
  const view = await getPortfolioView(commandEnv, session.discordUserId);
  const { msg } = await searchParams;
  return (
    <>
      {msg && <p className="warn">{msg}</p>}
      <h2>Audit trail</h2>
      <p className="muted">Every change is kept. Undo adds a correction instead of deleting history.</p>
      <form className="inline" action={undoLatest}>
        <input type="hidden" name="nonce" value={randomUUID()} />
        <button type="submit">Undo latest transaction</button>
      </form>
      <table>
        <thead><tr><th>#</th><th>When ({view.preferences.timezone})</th><th>Kind</th><th>Item</th><th>Qty</th><th>Cash change</th><th>Realized change</th><th>Source</th><th>Status</th></tr></thead>
        <tbody>
          {view.history.map((t) => (
            <tr key={t.id}>
              <td>{t.id}</td>
              <td>{formatLocal(t.occurredAt, view.preferences.timezone)}</td>
              <td><span className="tag">{t.kind}</span></td>
              <td>{t.itemName ?? ""}</td>
              <td>{t.quantity ?? ""}</td>
              <td className={t.cashDeltaCopper >= 0 ? "pos" : "neg"}>{g(t.cashDeltaCopper)}</td>
              <td>{t.realizedPnlDeltaCopper ? g(t.realizedPnlDeltaCopper) : ""}</td>
              <td className="muted">{t.source}</td>
              <td className="muted">{t.reversedById ? `undone by #${t.reversedById}` : t.reversesId ? `reverses #${t.reversesId}` : ""}</td>
            </tr>
          ))}
          {!view.history.length && <tr><td colSpan={9} className="muted">No transactions yet.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
