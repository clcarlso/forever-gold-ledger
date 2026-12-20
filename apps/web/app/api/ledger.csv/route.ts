import { NextResponse, type NextRequest } from "next/server";
import { currentSession } from "../../../lib/server";
import { queryLedger } from "../../../lib/ledger-query";
import { ledgerCsv } from "../../../lib/series";

export const dynamic = "force-dynamic";

/** The signed-in user's ledger as CSV, with the same filters as the Ledger page. */
export async function GET(req: NextRequest) {
  const session = await currentSession();
  if (!session) return new NextResponse("Sign in first.", { status: 401 });
  const p = req.nextUrl.searchParams;
  const { rows } = await queryLedger(session, {
    kind: p.get("kind") ?? undefined,
    item: p.get("item") ?? undefined,
    from: p.get("from") ?? undefined,
    to: p.get("to") ?? undefined,
  });
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(ledgerCsv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="gold-ledger-${day}.csv"`,
      "cache-control": "no-store",
    },
  });
}
