import "server-only";
import type { Session } from "./session";
import { loadLedger, matchItems } from "./data";
import { LEDGER_KINDS, filterLedger, type LedgerFilter } from "./series";

export interface LedgerParams {
  kind?: string;
  item?: string;
  from?: string;
  to?: string;
  page?: string;
}

const isDay = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined);

/** Ledger rows for the page and the CSV download, filtered the same way. */
export async function queryLedger(session: Session, params: LedgerParams) {
  const data = await loadLedger(session);
  const filter: LedgerFilter = {
    kind: (LEDGER_KINDS as readonly string[]).includes(params.kind ?? "") ? params.kind : undefined,
    from: isDay(params.from),
    to: isDay(params.to),
  };
  const item = (params.item ?? "").trim().slice(0, 80);
  if (item) {
    const ids = new Set((await matchItems(item)).map((i) => i.id));
    // Also match names of items in the ledger that the catalog search might miss.
    for (const [id, name] of data.names) if (name.toLowerCase().includes(item.toLowerCase())) ids.add(id);
    filter.itemIds = [...ids];
  }
  const rows = filterLedger(data.txs, filter, data.timeZone).reverse(); // newest first
  return { ...data, filter: { ...filter, item }, rows };
}

/** Query string for the current filters (pagination and CSV links keep them). */
export function filterQuery(f: { kind?: string; item?: string; from?: string; to?: string }, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ kind: f.kind, item: f.item, from: f.from, to: f.to, ...extra })) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
}
