import { createHmac, timingSafeEqual } from "node:crypto";

/** Signed, expiring session token: base64url(payload).base64url(hmac). No secrets inside. */
export interface Session {
  discordUserId: string;
  name: string;
  exp: number; // epoch seconds
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signSession(s: Session, secret: string): string {
  if (secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  const payload = b64(JSON.stringify(s));
  const mac = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

export function verifySession(token: string | undefined, secret: string, now = Date.now()): Session | null {
  if (!token || secret.length < 32) return null;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Session;
    if (typeof s.discordUserId !== "string" || typeof s.exp !== "number" || s.exp * 1000 < now) return null;
    return s;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = "fgl_session";
export const STATE_COOKIE = "fgl_oauth_state";
