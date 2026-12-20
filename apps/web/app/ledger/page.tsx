import { randomUUID } from "node:crypto";
import { formatLocal } from "@fgl/core";
import { requireSession } from "../../lib/server";
import { g } from "../../lib/format";
import { filterQuery, queryLedger, type LedgerParams } from "../../lib/ledger-query";
import { LEDGER_KINDS, ledgerTotals, paginate } from "../../lib/series";
import { undoLatest } from "../actions";

export const dynamic = "force-dynamic";

const PER_PAGE = 50;

export default async function LedgerPage({ searchParams }: { searchParams: Promise<LedgerParams & { msg?: string }> }) {
  const session = await requireSession();
  const params = await searchParams;
  const { rows, filter, timeZone, txs } = await queryLedger(session, params);
  const { rows: pageRows, page, pages } = paginate(rows, Number(params.page ?? 1), PER_PAGE);
  const totals = ledgerTotals(rows);
  const filtered = Boolean(filter.kind || filter.item || filter.from || filter.to);
  return (
    <>
      {params.msg && <p className="warn">{params.msg}</p>}
      <h2>Ledger</h2>
      <p className="muted">Every buy, sale and correction, from Discord and from this site. Undo adds a correction instead of deleting history.</p>

      <form className="inline filters" method="get" action="/ledger">
        <label>Kind
          <select name="kind" defaultValue={filter.kind ?? ""}>
            <option value="">All</option>
            {LEDGER_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </label>
        <label>Item<input name="item" defaultValue={filter.item} placeholder="Copper Bar" /></label>
        <label>From<input name="from" type="date" defaultValue={filter.from} /></label>
        <label>To<input name="to" type="date" defaultValue={filter.to} /></label>
        <button type="submit">Filter</button>
        {filtered && <a href="/ledger" className="link">Clear</a>}
        <a href={`/api/ledger.csv${filterQuery(filter)}`} className="link">Download CSV</a>
      </form>

      <div className="grid">
        <div className="card"><h3>{filtered ? "Matching" : "Transactions"}</h3><div className="v">{totals.count.toLocaleString("en-US")}</div>{filtered && <span className="muted">of {txs.length.toLocaleString("en-US")}</span>}</div>
        <div className="card"><h3>Spent on buys</h3><div className="v">{g(totals.bought)}</div></div>
        <div className="card"><h3>Sale proceeds</h3><div className="v">{g(totals.sold)}</div></div>
        <div className="card"><h3>Realized P&amp;L</h3><div className={`v ${totals.realized >= 0 ? "pos" : "neg"}`}>{g(totals.realized)}</div></div>
      </div>

      <div className="scroll">
        <table>
          <thead><tr><th>#</th><th>When ({timeZone})</th><th>Kind</th><th>Item</th><th>Qty</th><th>Unit price</th><th>Cash change</th><th>Realized</th><th>Source</th><th>Status</th></tr></thead>
          <tbody>
            {pageRows.map((t) => (
              <tr key={t.id} className={t.reversedById ? "undone" : undefined}>
                <td>{t.id}</td>
                <td className="nowrap">{formatLocal(t.occurredAt, timeZone)}</td>
                <td><span className={`tag tag-${t.kind}`}>{t.kind}</span></td>
                <td>{t.itemId !== null ? <a href={`/items/${t.itemId}`}>{t.itemName}</a> : ""}</td>
                <td>{t.quantity ?? ""}</td>
                <td>{t.unitPriceCopper !== null ? g(t.unitPriceCopper) : ""}</td>
                <td className={t.cashDeltaCopper >= 0 ? "pos" : "neg"}>{g(t.cashDeltaCopper)}</td>
                <td className={t.realizedPnlDeltaCopper >= 0 ? "pos" : "neg"}>{t.realizedPnlDeltaCopper ? g(t.realizedPnlDeltaCopper) : ""}</td>
                <td className="muted">{t.source}</td>
                <td className="muted">{t.reversedById ? `undone by #${t.reversedById}` : t.reversesId ? `reverses #${t.reversesId}` : ""}</td>
              </tr>
            ))}
            {!pageRows.length && <tr><td colSpan={10} className="muted">{filtered ? "Nothing matches these filters." : "No transactions yet."}</td></tr>}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <nav className="pager">
          {page > 1 ? <a href={`/ledger${filterQuery(filter, { page: String(page - 1) })}`}>← Newer</a> : <span />}
          <span className="muted">Page {page} of {pages}</span>
          {page < pages ? <a href={`/ledger${filterQuery(filter, { page: String(page + 1) })}`}>Older →</a> : <span />}
        </nav>
      )}

      <form className="inline" action={undoLatest}>
        <input type="hidden" name="nonce" value={randomUUID()} />
        <button type="submit" className="secondary">Undo latest transaction</button>
      </form>
    </>
  );
}
