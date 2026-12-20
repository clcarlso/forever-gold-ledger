import { requireSession } from "../../lib/server";

export const dynamic = "force-dynamic";

export default async function DataPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireSession();
  const { msg } = await searchParams;
  return (
    <>
      {msg && <p className="warn">{msg}</p>}
      <h2>Export</h2>
      <p>Download your profile and full transaction history as JSON. It contains no secrets.</p>
      <p><a href="/api/export" style={{ color: "var(--gold)" }}>Download export</a></p>
      <h2>Import</h2>
      <p className="muted">An export can be imported once, into a ledger with no transactions yet. Every row is replayed through the normal ledger rules.</p>
      <form action="/api/import" method="post" encType="multipart/form-data" className="inline">
        <input type="file" name="file" accept="application/json" required />
        <button type="submit">Validate and import</button>
      </form>
    </>
  );
}
