import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { STATE_COOKIE } from "../../../../lib/session";
import { runtime } from "../../../../lib/server";

export async function GET() {
  const { env } = await runtime();
  if (!env.DISCORD_APPLICATION_ID || !env.DASHBOARD_URL) {
    return new NextResponse("Discord sign-in is not configured (DISCORD_APPLICATION_ID, DISCORD_CLIENT_SECRET, DASHBOARD_URL).", { status: 503 });
  }
  const state = randomBytes(16).toString("base64url");
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", env.DISCORD_APPLICATION_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "identify");
  url.searchParams.set("redirect_uri", new URL("/api/auth/callback", env.DASHBOARD_URL).toString());
  url.searchParams.set("state", state);
  const res = NextResponse.redirect(url);
  res.cookies.set(STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", secure: env.NODE_ENV === "production", maxAge: 600, path: "/" });
  return res;
}
