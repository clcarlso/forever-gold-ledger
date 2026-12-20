import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "../lib/session";

const secret = "s".repeat(40);

describe("dashboard session cookies", () => {
  it("round-trips a signed session", () => {
    const t = signSession({ discordUserId: "1", name: "a", exp: Math.floor(Date.now() / 1000) + 60 }, secret);
    expect(verifySession(t, secret)?.discordUserId).toBe("1");
  });
  it("rejects tampering, wrong secrets, expiry and short secrets", () => {
    const t = signSession({ discordUserId: "1", name: "a", exp: Math.floor(Date.now() / 1000) + 60 }, secret);
    const [p, m] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ discordUserId: "2", name: "a", exp: 9e9 })).toString("base64url");
    expect(verifySession(`${forged}.${m}`, secret)).toBeNull();
    expect(verifySession(`${p}.${m}x`, secret)).toBeNull();
    expect(verifySession(t, "t".repeat(40))).toBeNull();
    expect(verifySession(signSession({ discordUserId: "1", name: "a", exp: 1 }, secret), secret)).toBeNull();
    expect(() => signSession({ discordUserId: "1", name: "a", exp: 1 }, "short")).toThrow();
    expect(verifySession(undefined, secret)).toBeNull();
  });
});
