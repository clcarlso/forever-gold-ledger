import { NextResponse } from "next/server";
import { exportLedger } from "@fgl/ledger";
import { currentSession, runtime } from "../../../lib/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await currentSession();
  if (!session) return new NextResponse("Sign in first.", { status: 401 });
  const { commandEnv: env } = await runtime();
  const user = await env.ledger.ensureUser(session.discordUserId);
  const data = await exportLedger(env.ledger, user.id);
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="forever-gold-ledger-${new Date().toISOString().slice(0, 10)}.json"` },
  });
}
