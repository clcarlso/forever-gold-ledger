import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, STATE_COOKIE, signSession } from "../../../../lib/session";
import { runtime } from "../../../../lib/server";

/** Discord OAuth2 code exchange (scope: identify). Only allowlisted users get a session. */
export async function GET(req: NextRequest) {
  const { env } = await runtime();
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (!code || !state || state !== req.cookies.get(STATE_COOKIE)?.value) return new NextResponse("Invalid sign-in state.", { status: 400 });
  if (!env.DISCORD_APPLICATION_ID || !env.DISCORD_CLIENT_SECRET || !env.DASHBOARD_URL || !env.SESSION_SECRET) {
    return new NextResponse("Discord sign-in is not configured.", { status: 503 });
  }
  const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.DISCORD_APPLICATION_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: new URL("/api/auth/callback", env.DASHBOARD_URL).toString(),
    }),
  });
  if (!tokenRes.ok) return new NextResponse("Discord sign-in failed.", { status: 502 });
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  const meRes = await fetch("https://discord.com/api/users/@me", { headers: { authorization: `Bearer ${access_token}` } });
  if (!meRes.ok) return new NextResponse("Could not read your Discord profile.", { status: 502 });
  const me = (await meRes.json()) as { id: string; username: string };
  if (env.DISCORD_ALLOWED_USER_IDS.length && !env.DISCORD_ALLOWED_USER_IDS.includes(me.id)) {
    return new NextResponse("This Discord account is not allowed to use this dashboard.", { status: 403 });
  }
  const token = signSession({ discordUserId: me.id, name: me.username, exp: Math.floor(Date.now() / 1000) + 7 * 86_400 }, env.SESSION_SECRET);
  const res = NextResponse.redirect(new URL("/", env.DASHBOARD_URL));
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: env.NODE_ENV === "production", maxAge: 7 * 86_400, path: "/" });
  res.cookies.delete(STATE_COOKIE);
  return res;
}
