import { NextResponse, type NextRequest } from "next/server";
import { importLedger } from "@fgl/ledger";
import { currentSession, runtime } from "../../../lib/server";

export async function POST(req: NextRequest) {
  const session = await currentSession();
  if (!session) return new NextResponse("Sign in first.", { status: 401 });
  const { commandEnv: env } = await runtime();
  const user = await env.ledger.ensureUser(session.discordUserId);
  const form = await req.formData();
  const file = form.get("file");
  let msg: string;
  try {
    if (!(file instanceof File) || file.size > 5_000_000) throw new Error("Choose an export file under 5 MB.");
    const result = await importLedger(env.db, env.ledger, user.id, JSON.parse(await file.text()));
    msg = result.status === "imported" ? `Imported ${result.transactions} transaction(s).` : "This file was already imported.";
  } catch (err) {
    msg = err instanceof Error ? err.message : "Import failed.";
  }
  return NextResponse.redirect(new URL(`/data?msg=${encodeURIComponent(msg)}`, req.url), 303);
}
