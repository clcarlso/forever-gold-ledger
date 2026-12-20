import { NextResponse } from "next/server";
import { runtime } from "../../../lib/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const { commandEnv } = await runtime();
  const ctx = await commandEnv.market.context(new Date());
  return NextResponse.json({ ok: true, market: ctx.market.key, freshness: ctx.freshness.status, provider: ctx.health.ok });
}
