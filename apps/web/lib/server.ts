import "server-only";
import path from "node:path";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createRuntime, type Runtime } from "@fgl/commands";
import { SESSION_COOKIE, verifySession, type Session } from "./session";

const g = globalThis as unknown as { __fglRuntime?: Promise<Runtime> };

/** One runtime per server process. Database credentials never reach the browser. */
export function runtime(): Promise<Runtime> {
  if (!g.__fglRuntime) {
    const root = process.env.FGL_ROOT ?? path.resolve(process.cwd(), "../..");
    g.__fglRuntime = createRuntime({
      MIGRATIONS_DIR: process.env.MIGRATIONS_DIR ?? path.join(root, "packages/db/migrations"),
      FIXTURE_PATH: process.env.FIXTURE_PATH ?? path.join(root, "packages/market/fixtures/normal-horde-us.json"),
    });
  }
  return g.__fglRuntime;
}

export async function currentSession(): Promise<Session | null> {
  const { env } = await runtime();
  if (env.NODE_ENV !== "production" && env.DASHBOARD_DEV_USER_ID) {
    return { discordUserId: env.DASHBOARD_DEV_USER_ID, name: "dev", exp: Date.now() / 1000 + 3600 };
  }
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const s = verifySession(token, env.SESSION_SECRET ?? "");
  if (!s) return null;
  if (env.DISCORD_ALLOWED_USER_IDS.length && !env.DISCORD_ALLOWED_USER_IDS.includes(s.discordUserId)) return null;
  return s;
}

export async function requireSession(): Promise<Session> {
  const s = await currentSession();
  if (!s) redirect("/login");
  return s;
}

/** The session if there might be one; skips the database for visitors with no cookie (and during the build). */
export async function optionalSession(): Promise<Session | null> {
  const maybe = Boolean(process.env.DASHBOARD_DEV_USER_ID) || (await cookies()).has(SESSION_COOKIE);
  return maybe ? currentSession().catch(() => null) : null;
}
